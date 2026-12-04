use std::io::{BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use bigbud_desktop_supervisor::{
    DEFAULT_MAX_FRAME_BYTES, LINK_REPORT_PROTOCOL_MINOR, PROTOCOL_MAJOR, read_frame, v1,
    write_frame,
};

/// A supervisor process with owner-link thresholds short enough for a test.
struct Supervisor {
    child: Child,
    stdin: ChildStdin,
    frames: Receiver<v1::Frame>,
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        let _kill_result = self.child.kill();
        let _wait_result = self.child.wait();
    }
}

impl Supervisor {
    fn spawn() -> Result<Self, String> {
        let mut child = Command::new(env!("CARGO_BIN_EXE_bigbud-desktop-supervisor"))
            .env("BIGBUD_SUPERVISOR_LINK_HEARTBEAT_MS", "300")
            .env("BIGBUD_SUPERVISOR_LINK_SUSPECT_MS", "600")
            .env("BIGBUD_SUPERVISOR_LINK_RECONNECT_MS", "1200")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _kill_result = child.kill();
            let _wait_result = child.wait();
            return Err("desktop supervisor stdio was not piped".to_owned());
        };
        let (sender, frames) = mpsc::channel();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Ok(Some(frame)) = read_frame(&mut reader, DEFAULT_MAX_FRAME_BYTES) {
                if sender.send(frame).is_err() {
                    return;
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            frames,
        })
    }

    fn send(&mut self, payload: v1::frame::Payload) -> Result<(), String> {
        let frame = v1::Frame {
            payload: Some(payload),
        };
        write_frame(&mut self.stdin, &frame, DEFAULT_MAX_FRAME_BYTES)
            .map_err(|error| error.to_string())?;
        self.stdin.flush().map_err(|error| error.to_string())
    }

    fn receive(&self, timeout: Duration) -> Result<v1::frame::Payload, String> {
        self.frames
            .recv_timeout(timeout)
            .map_err(|error| format!("no supervisor frame: {error}"))?
            .payload
            .ok_or_else(|| "supervisor frame had no payload".to_owned())
    }

    fn attach(&mut self, protocol_minor: u32) -> Result<(), String> {
        self.send(v1::frame::Payload::ClientHello(v1::ClientHello {
            protocol_major: PROTOCOL_MAJOR,
            protocol_minor,
            client_instance_id: "epoch-1".to_owned(),
            requested_limits: None,
        }))?;
        let v1::frame::Payload::SupervisorHello(_) = self.receive(Duration::from_secs(2))? else {
            return Err("supervisor did not complete the handshake".to_owned());
        };
        self.send(v1::frame::Payload::AttachConsumer(v1::AttachConsumer {
            consumer_id: "main".to_owned(),
            consumer_generation: 1,
            server_epoch: "epoch-1".to_owned(),
            applied_sequence: 0,
        }))?;
        let v1::frame::Payload::ConsumerAttached(_) = self.receive(Duration::from_secs(2))? else {
            return Err("supervisor did not attach the consumer".to_owned());
        };
        Ok(())
    }

    fn heartbeat(&mut self) -> Result<(), String> {
        self.send(v1::frame::Payload::Heartbeat(v1::Heartbeat {
            monotonic_millis: 7,
            suspended_millis: 0,
        }))
    }

    /// Waits for the next pushed link snapshot in `state`, skipping heartbeats.
    fn wait_for_link(&self, state: v1::LinkState) -> Result<v1::MetricsSnapshot, String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match self.receive(remaining)? {
                v1::frame::Payload::MetricsSnapshot(snapshot) if snapshot.link_state() == state => {
                    return Ok(snapshot);
                }
                v1::frame::Payload::MetricsSnapshot(_) => {}
                other => return Err(format!("unexpected frame while waiting: {other:?}")),
            }
        }
    }
}

fn silent_owner_scenario() -> Result<(), String> {
    let mut supervisor = Supervisor::spawn()?;
    supervisor.attach(LINK_REPORT_PROTOCOL_MINOR)?;
    let suspect = supervisor.wait_for_link(v1::LinkState::Suspect)?;
    if suspect.link_silence_ms < 600 || suspect.consumers.len() != 1 {
        return Err(format!("suspect snapshot is inconsistent: {suspect:?}"));
    }
    let reconnect = supervisor.wait_for_link(v1::LinkState::Reconnecting)?;
    if reconnect.link_silence_ms < 1_200 {
        return Err(format!("reconnect came too early: {reconnect:?}"));
    }
    supervisor.heartbeat()?;
    match supervisor.receive(Duration::from_secs(2))? {
        v1::frame::Payload::Heartbeat(echo) if echo.monotonic_millis == 7 => {}
        other => return Err(format!("expected the heartbeat echo, got {other:?}")),
    }
    let live = supervisor.wait_for_link(v1::LinkState::Live)?;
    if live.link_silence_ms > 100 {
        return Err(format!("recovered link still reports silence: {live:?}"));
    }
    Ok(())
}

fn pre_1_5_owner_scenario() -> Result<(), String> {
    let mut supervisor = Supervisor::spawn()?;
    supervisor.attach(LINK_REPORT_PROTOCOL_MINOR - 1)?;
    thread::sleep(Duration::from_millis(1_500));
    supervisor.heartbeat()?;
    match supervisor.receive(Duration::from_secs(2))? {
        v1::frame::Payload::Heartbeat(_) => Ok(()),
        other => Err(format!("a pre-1.5 owner received an unsolicited {other:?}")),
    }
}

#[test]
fn silent_owner_is_reported_suspect_then_asked_to_reconnect() {
    let result = silent_owner_scenario();
    assert!(result.is_ok(), "owner link scenario failed: {result:?}");
}

#[test]
fn pre_1_5_owners_never_receive_unsolicited_link_snapshots() {
    let result = pre_1_5_owner_scenario();
    assert!(result.is_ok(), "pre-1.5 owner scenario failed: {result:?}");
}
