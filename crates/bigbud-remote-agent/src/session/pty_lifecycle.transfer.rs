//! One terminal's lifecycle across an in-place upgrade: its screen, activity facts, responder
//! and spool. The export runs while every terminal operation is frozen.

use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bigbud_protocol::handoff as wire;

use super::super::pty_lifecycle_host::{HostLifecycle, kind};
use super::super::terminal_host::upgrade::codec::{activity_from_wire, activity_to_wire};
use super::{LifeState, PtyLifecycle, PtyShared, Responder, SCREEN_QUEUE_BYTES};
use crate::pty;
use crate::terminal_policy::ActivityTracker;
use crate::terminal_screen::{ScreenActor, ScreenActorConfig};
use crate::terminal_spool::SpoolState;

/// How long the whole export may wait for screens, input and history to settle.
pub(crate) const EXPORT_BUDGET: Duration = Duration::from_secs(3);

impl PtyLifecycle {
    /// The screen as a checkpoint covering all output up to `through`. Every query in that
    /// output has reached the responder when this returns.
    pub(crate) fn export_screen(
        &self,
        through: u64,
        deadline: Instant,
    ) -> Result<Option<Vec<u8>>, &'static str> {
        let Some(screen) = &self.screen else {
            return Ok(None);
        };
        let copy = screen
            .snapshot_fenced(deadline)
            .map_err(|_| "screen-not-ready")?;
        if copy.through_sequence() != through {
            return Err("screen-not-ready");
        }
        copy.checkpoint(self.scrollback_rows)
            .map(Some)
            .map_err(|_| "screen-not-ready")
    }

    /// Everything but the screen; the spool is durable up to `through` afterwards.
    pub(crate) fn export(&self, deadline: Instant) -> Result<wire::Lifecycle, &'static str> {
        let spool = match self.spool().as_ref() {
            Some(spool) => {
                spool
                    .flush(deadline.saturating_duration_since(Instant::now()))
                    .map_err(|_| "history-not-saved")?;
                true
            }
            None => false,
        };
        let state = self.lock();
        if state.closing && !state.exited {
            return Err("terminal-closing");
        }
        Ok(wire::Lifecycle {
            managed: self.managed(),
            cols: u32::from(state.cols),
            rows: u32::from(state.rows),
            scrollback_rows: self.scrollback_rows as u64,
            last_checkpoint_ms: state.last_checkpoint_ms,
            activity: Some(activity_to_wire(state.activity.export())),
            responder: Some(state.responder.export().ok_or("terminal-attaching")?),
            screen: None,
            spool,
        })
    }

    pub(crate) fn adopt(
        handle: Arc<pty::PtyHandle>,
        host: Arc<HostLifecycle>,
        lifecycle: &wire::Lifecycle,
        through: u64,
    ) -> Option<Arc<Self>> {
        let now = host.now_ms();
        let pty_id = handle.id.clone();
        let cols = u16::try_from(lifecycle.cols).ok()?;
        let rows = u16::try_from(lifecycle.rows).ok()?;
        let activity = activity_from_wire(lifecycle.managed, lifecycle.activity.as_ref()?);
        let exited = !handle.is_running();
        let shared = Arc::new(PtyShared {
            pty_id: pty_id.clone(),
            managed: lifecycle.managed,
            handle: Arc::clone(&handle),
            host: Arc::clone(&host),
            state: Mutex::new(LifeState {
                activity: ActivityTracker::adopt(activity),
                responder: Responder::adopt(lifecycle.responder.as_ref()?),
                cols,
                rows,
                closing: false,
                exited,
                reported: None,
                next_probe_at: now,
                last_checkpoint_ms: lifecycle.last_checkpoint_ms,
            }),
        });
        let config = ScreenActorConfig {
            start_sequence: through,
            queue_bytes: SCREEN_QUEUE_BYTES,
            ..ScreenActorConfig::new(cols, rows)
        };
        let sink = Arc::clone(&shared);
        let screen = lifecycle.screen.as_deref().and_then(|checkpoint| {
            ScreenActor::restore(
                config,
                checkpoint,
                Box::new(move |event| sink.on_screen_event(event)),
            )
            .map_err(|error| eprintln!("terminal screen not carried over: {error}"))
            .ok()
        });
        let spool = lifecycle.spool.then(|| host.spool()).flatten();
        let spool = spool.and_then(|store| {
            store
                .adopt_writer(&pty_id, through)
                .map_err(|error| {
                    // Its history ends here. Never let a later restore present it as complete.
                    eprintln!("terminal history not continued: {}", error.code());
                    if store.mark(&pty_id, SpoolState::Closed, now).is_err() {
                        eprintln!("terminal history left for the sweep");
                    }
                    host.notice(&pty_id, kind::SPOOL_DEGRADED, 0);
                })
                .ok()
        });
        let adopted = Arc::new(Self {
            shared,
            screen,
            spool: Mutex::new(spool),
            scrollback_rows: usize::try_from(lifecycle.scrollback_rows).ok()?,
            screen_epoch: AtomicU64::new(0),
        });
        // A resize can reach the terminal just before the freeze and its record just after.
        if let Some(actual) = handle.window_size()
            && actual != (cols, rows)
        {
            adopted.resized(actual.0, actual.1);
        }
        Some(adopted)
    }
}
