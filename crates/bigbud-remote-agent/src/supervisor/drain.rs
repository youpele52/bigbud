use crate::AgentSession;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// One terminal drain owner per process. A signal arriving during an accepted
/// restart waits here: the restart either exits the process or, when it could
/// not settle, releases ownership so the signal path drains with exit 143/1.
static DRAIN_OWNER: Mutex<()> = Mutex::new(());

fn drain_owner() -> io::Result<std::sync::MutexGuard<'static, ()>> {
    DRAIN_OWNER
        .lock()
        .map_err(|_| io::Error::other("supervisor drain owner poisoned"))
}

/// Ownership for an in-place upgrade, which must not overlap a shutdown. Never waits.
#[cfg(unix)]
pub(super) fn try_own() -> Option<std::sync::MutexGuard<'static, ()>> {
    DRAIN_OWNER.try_lock().ok()
}

/// Own the accepted shutdown independently of response admission/delivery.
/// Unknown child settlement never reaches the publication seal or process exit.
pub(super) fn complete_restart(
    sessions: &Arc<Mutex<AgentSession>>,
    writer: &super::Writer,
    mut response: bigbud_protocol::v1::Frame,
) -> io::Result<()> {
    // Held through finish_restart's process exit; released only when unsettled.
    let _owner = drain_owner()?;
    if !settle_restart(sessions)? {
        if let Some(bigbud_protocol::v1::frame::Payload::SupervisorShutdownResponse(value)) =
            &mut response.payload
        {
            value.accepted = false;
            value.detail = "shutdown-cleanup-unknown".to_owned();
        }
        return super::write_responses(writer, vec![response]);
    }
    #[cfg(test)]
    let response_pressure = super::test_hooks::after_restart_seal(writer);
    // Nonblocking, best-effort admission: even encoded-budget exhaustion or
    // a full/dead requester cannot abandon a sealed, resource-settled shutdown.
    if let Err(error) = writer.enqueue_terminal(&response) {
        eprintln!("remote agent shutdown response unavailable: {error}");
        writer.cancel();
    }
    #[cfg(test)]
    drop(response_pressure);
    finish_restart()
}

/// The existing restart fence, with socket completion outside the session lock.
pub(super) fn settle_restart(sessions: &Arc<Mutex<AgentSession>>) -> io::Result<bool> {
    #[cfg(unix)]
    stop_service_lease(sessions)?;
    let mut settled = wait_until_idle(sessions)?;
    if !settled {
        sessions
            .lock()
            .map_err(|_| io::Error::other("agent session lock poisoned"))?
            .force_restart_work();
        #[cfg(unix)]
        stop_service_lease(sessions)?;
        settled = wait_until_idle(sessions)?;
    }
    if !settled {
        eprintln!("remote agent restart shutdown could not verify all owned work stopped");
    }
    Ok(settled)
}

/// Signal-initiated termination: the restart fence without a requester. Stops
/// admission, issues the tree-aware Stop to owned work, then settles it with the
/// same bounded wait and forced fallback as an accepted restart.
pub(super) fn terminate_on_signal(
    sessions: &Arc<Mutex<AgentSession>>,
    deadline: Instant,
) -> io::Result<bool> {
    let _owner = drain_owner()?;
    let evidence = sessions
        .lock()
        .map_err(|_| io::Error::other("agent session lock poisoned"))?
        .interrupt_owned_work_for_restart();
    if evidence.pty_failures > 0 {
        // The forced fallback inside settle_restart still covers these PTYs.
        eprintln!(
            "remote agent signal stop could not signal {} PTY sessions",
            evidence.pty_failures
        );
    }
    let settled = settle_restart(sessions)?;
    if settled {
        let transport_deadline = deadline.min(Instant::now() + Duration::from_secs(5));
        if let Err(error) = super::job_lifecycle::drain_all(transport_deadline) {
            eprintln!("remote agent signal shutdown transport drain incomplete: {error}");
        }
    }
    Ok(settled)
}

fn finish_restart() -> ! {
    if let Err(error) = super::job_lifecycle::drain_all(Instant::now() + Duration::from_secs(5)) {
        // Owned work was verified settled before sealing. Transport failure
        // requires explicit cancellation, not reopening mutations or hanging.
        eprintln!("remote agent shutdown transport drain incomplete: {error}");
    }
    super::super::control::exit_supervisor();
}

fn wait_until_idle(sessions: &Arc<Mutex<AgentSession>>) -> io::Result<bool> {
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        if super::job_lifecycle::settled()
            && sessions
                .lock()
                .map_err(|_| io::Error::other("agent session lock poisoned"))?
                .restart_work_idle()
            && super::job_lifecycle::seal()
        {
            return Ok(true);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(false)
}

// Clone under the global lock, then await original native children outside it.
#[cfg(unix)]
fn stop_service_lease(sessions: &Arc<Mutex<AgentSession>>) -> io::Result<()> {
    let lease = sessions
        .lock()
        .map_err(|_| io::Error::other("agent session poisoned"))?
        .service_lease_for_retirement();
    if let Some(lease) = lease {
        // Failure remains active/uncertain; the existing idle fence refuses shutdown.
        if let Err(error) = lease.stop_for_retirement() {
            eprintln!("remote agent service lease retirement is unsettled: {error}");
        }
    }
    Ok(())
}
