use super::output::{Output, try_write_cancellable_event};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use transcribe_cpp::CancelToken;

const CHALLENGE_INTERVAL: Duration = Duration::from_millis(250);
const LEASE_DURATION: Duration = Duration::from_millis(1500);
const WATCHDOG_INTERVAL: Duration = Duration::from_millis(10);
const MAX_HOLD_DURATION: Duration = Duration::from_secs(300);

#[derive(Clone)]
pub(super) struct HoldLease(Arc<Inner>);

pub(super) struct CancelOnDrop(pub(super) CancelToken);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

struct Inner {
    hold_id: String,
    session_id: String,
    state: Mutex<State>,
    stopped: AtomicBool,
    cancel: CancelToken,
}

struct State {
    started: Instant,
    outstanding: Option<(u64, Instant)>,
    next_challenge: u64,
    expires: Instant,
    confirmed: bool,
}

fn expired(state: &State, now: Instant) -> bool {
    now >= state.expires || now >= state.started + MAX_HOLD_DURATION
}

impl HoldLease {
    pub(super) fn new(session_id: String, hold_id: String, cancel: CancelToken) -> Self {
        let now = Instant::now();
        Self(Arc::new(Inner {
            hold_id,
            session_id,
            state: Mutex::new(State {
                started: now,
                outstanding: None,
                next_challenge: 1,
                expires: now + LEASE_DURATION,
                confirmed: false,
            }),
            stopped: AtomicBool::new(false),
            cancel,
        }))
    }

    pub(super) fn start_monitor(
        &self,
        output: Output,
        controls: std::sync::mpsc::Sender<super::session::Control>,
    ) {
        let emitter_lease = self.clone();
        let emitter_cancel = self.0.cancel.clone();
        thread::spawn(move || {
            let mut next = Instant::now();
            while !emitter_lease.0.stopped.load(Ordering::Acquire) && !emitter_cancel.is_cancelled()
            {
                let now = Instant::now();
                if now >= next {
                    if let Some(challenge) = emitter_lease.issue(now)
                        && !emitter_cancel.is_cancelled()
                        && !emitter_lease.0.stopped.load(Ordering::Acquire)
                    {
                        let _queued = try_write_cancellable_event(
                            &output,
                            json!({
                                "type":"hold-challenge",
                                "id":emitter_lease.0.session_id,
                                "holdId":emitter_lease.0.hold_id,
                                "challenge":challenge,
                            }),
                            &emitter_cancel,
                        );
                    }
                    next = now + CHALLENGE_INTERVAL;
                }
                thread::sleep(Duration::from_millis(10));
            }
            emitter_lease.stop();
        });
        let watchdog_lease = self.clone();
        let cancel = self.0.cancel.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(WATCHDOG_INTERVAL);
                if watchdog_lease.0.stopped.load(Ordering::Acquire) {
                    break;
                }
                if cancel.is_cancelled() {
                    watchdog_lease.stop();
                    break;
                }
                let lease_expired = watchdog_lease
                    .0
                    .state
                    .lock()
                    .map(|state| expired(&state, Instant::now()))
                    .unwrap_or(true);
                if lease_expired {
                    cancel.cancel();
                    let _sent = controls.send(super::session::Control::Cancel);
                    watchdog_lease.stop();
                    break;
                }
            }
        });
    }

    pub(super) fn wait_for_initial_confirmation(&self) -> bool {
        loop {
            if self.capture_authorized() {
                return true;
            }
            if self.0.stopped.load(Ordering::Acquire) || self.0.cancel.is_cancelled() {
                return false;
            }
            thread::sleep(WATCHDOG_INTERVAL);
        }
    }

    fn capture_authorized(&self) -> bool {
        self.0
            .state
            .lock()
            .map(|state| state.confirmed)
            .unwrap_or(false)
            && !self.0.stopped.load(Ordering::Acquire)
            && !self.0.cancel.is_cancelled()
    }

    fn issue(&self, now: Instant) -> Option<u64> {
        let Ok(mut state) = self.0.state.lock() else {
            self.stop();
            return None;
        };
        if self.0.stopped.load(Ordering::Acquire)
            || self.0.cancel.is_cancelled()
            || state.outstanding.is_some()
            || now >= state.expires
            || now >= state.started + MAX_HOLD_DURATION
        {
            return None;
        }
        let challenge = state.next_challenge;
        state.next_challenge = state.next_challenge.saturating_add(1);
        state.outstanding = Some((challenge, now));
        Some(challenge)
    }

    pub(super) fn renew(&self, hold_id: &str, challenge: u64, now: Instant) -> bool {
        if hold_id != self.0.hold_id
            || self.0.stopped.load(Ordering::Acquire)
            || self.0.cancel.is_cancelled()
        {
            return false;
        }
        let Ok(mut state) = self.0.state.lock() else {
            return false;
        };
        let Some((expected, issued)) = state.outstanding else {
            return false;
        };
        if challenge != expected || now >= issued + LEASE_DURATION {
            return false;
        }
        state.outstanding = None;
        state.expires = issued + LEASE_DURATION;
        state.confirmed = true;
        true
    }

    pub(super) fn stop(&self) {
        self.0.stopped.store(true, Ordering::Release);
    }

    #[cfg(test)]
    fn issue_test(&self, now: Instant) -> Option<u64> {
        self.issue(now)
    }
}

#[cfg(test)]
mod tests {
    use super::super::output::Output;
    use super::{
        CHALLENGE_INTERVAL, CancelOnDrop, HoldLease, LEASE_DURATION, MAX_HOLD_DURATION, State,
        expired,
    };
    use std::io::{self, Write};
    use std::sync::atomic::AtomicBool;
    use std::sync::mpsc::{self, Receiver, SyncSender};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    fn lease(hold_id: &str, expires: Instant) -> HoldLease {
        HoldLease(Arc::new(super::Inner {
            hold_id: hold_id.to_owned(),
            session_id: "session".to_owned(),
            state: Mutex::new(State {
                started: expires
                    .checked_sub(LEASE_DURATION)
                    .expect("synthetic expiry follows lease start"),
                outstanding: None,
                next_challenge: 1,
                expires,
                confirmed: false,
            }),
            stopped: AtomicBool::new(false),
            cancel: transcribe_cpp::CancelToken::new(),
        }))
    }

    #[test]
    fn capture_requires_a_timely_initial_confirmation() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        assert!(!lease.capture_authorized());
        let challenge = lease.issue_test(now).unwrap();
        assert!(!lease.capture_authorized());
        assert!(lease.renew("hold-A", challenge, now + CHALLENGE_INTERVAL));
        assert!(lease.capture_authorized());
        lease.stop();
        assert!(!lease.capture_authorized());
    }

    #[test]
    fn challenge_is_single_outstanding_and_renewal_is_identity_bound() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        let challenge = lease.issue_test(now).unwrap();
        assert_eq!(lease.issue_test(now + CHALLENGE_INTERVAL), None);
        assert!(!lease.renew("hold-B", challenge, now));
        assert!(!lease.renew("hold-A", challenge + 1, now));
        assert!(lease.renew("hold-A", challenge, now + CHALLENGE_INTERVAL));
        assert!(!lease.renew("hold-A", challenge, now + LEASE_DURATION));
        let next = lease.issue_test(now + CHALLENGE_INTERVAL * 2).unwrap();
        assert_eq!(next, challenge + 1);
        assert!(!lease.renew("hold-A", challenge, now + CHALLENGE_INTERVAL * 2));
        assert!(lease.renew("hold-A", next, now + CHALLENGE_INTERVAL * 2));
    }

    #[test]
    fn a_challenge_cannot_be_renewed_after_its_issued_deadline() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        let challenge = lease.issue_test(now).unwrap();
        assert!(!lease.renew("hold-A", challenge, now + LEASE_DURATION));
    }

    #[test]
    fn controlled_stop_disables_challenges_and_replayed_renewals() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        let challenge = lease.issue_test(now).unwrap();
        lease.stop();
        assert!(!lease.renew("hold-A", challenge, now));
        assert_eq!(lease.issue_test(now + CHALLENGE_INTERVAL), None);
    }

    #[test]
    fn worker_exit_guard_disables_lease_renewal_and_challenges() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        let challenge = lease.issue_test(now).unwrap();
        drop(CancelOnDrop(lease.0.cancel.clone()));
        assert!(lease.0.cancel.is_cancelled());
        assert!(!lease.renew("hold-A", challenge, now));
        assert_eq!(lease.issue_test(now + CHALLENGE_INTERVAL), None);
    }

    #[test]
    fn session_terminal_cancellation_stops_lease_without_extra_control() {
        let output = Output::new(io::sink());
        let (control_tx, control_rx) = mpsc::channel();
        let cancel = transcribe_cpp::CancelToken::new();
        let lease = HoldLease::new("session".to_owned(), "hold-A".to_owned(), cancel.clone());
        lease.start_monitor(output, control_tx);
        cancel.cancel();
        let deadline = Instant::now() + Duration::from_secs(1);
        while !lease.0.stopped.load(std::sync::atomic::Ordering::Acquire)
            && Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(5));
        }
        assert!(lease.0.stopped.load(std::sync::atomic::Ordering::Acquire));
        assert!(control_rx.try_recv().is_err());
    }

    struct FirstWriteStalls {
        entered: SyncSender<()>,
        release: Receiver<()>,
        first_write: bool,
    }

    impl Write for FirstWriteStalls {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.first_write {
                self.first_write = false;
                self.entered
                    .send(())
                    .map_err(|_| io::Error::other("test writer signal closed"))?;
                self.release
                    .recv()
                    .map_err(|_| io::Error::other("test writer release closed"))?;
            }
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn stalled_stdout_does_not_block_lease_expiry_control() {
        let (entered_tx, entered_rx) = mpsc::sync_channel(1);
        let (release_tx, release_rx) = mpsc::channel();
        let output = Output::new(FirstWriteStalls {
            entered: entered_tx,
            release: release_rx,
            first_write: true,
        });
        let (control_tx, control_rx) = mpsc::channel();
        let cancel = transcribe_cpp::CancelToken::new();
        let lease = HoldLease::new("session".to_owned(), "hold-A".to_owned(), cancel.clone());
        lease.start_monitor(output, control_tx);
        entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(
            control_rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            super::super::session::Control::Cancel
        );
        assert!(cancel.is_cancelled());
        release_tx.send(()).unwrap();
        lease.stop();
    }

    #[test]
    fn hold_has_an_absolute_five_minute_deadline() {
        let now = Instant::now();
        let lease = lease("hold-A", now + LEASE_DURATION);
        let mut state = lease.0.state.lock().unwrap();
        state.started = now;
        state.expires = now + MAX_HOLD_DURATION + Duration::from_secs(1);
        assert!(!expired(
            &state,
            (now + MAX_HOLD_DURATION)
                .checked_sub(Duration::from_secs(1))
                .expect("synthetic five-minute timestamp follows one second")
        ));
        assert!(expired(&state, now + MAX_HOLD_DURATION));
    }
}
