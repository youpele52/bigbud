use std::io;
use std::sync::{Mutex, MutexGuard};

static SPAWN: Mutex<()> = Mutex::new(());

#[cfg(any(test, feature = "test-support"))]
thread_local! {
    static ON_CONTENTION: std::cell::Cell<Option<std::sync::mpsc::Sender<()>>> = const { std::cell::Cell::new(None) };
}

/// One-shot test observation on the calling thread only, never a production callback.
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub fn observe_contention(sender: std::sync::mpsc::Sender<()>) {
    ON_CONTENTION.set(Some(sender));
}

/// Serializes PTY master creation through CLOEXEC setup with participating
/// command launches (agent runner, clipboard and spool backup). Other launchers
/// are not implicitly protected. Never lock or drop this guard in a forked child.
pub fn lock() -> io::Result<MutexGuard<'static, ()>> {
    #[cfg(any(test, feature = "test-support"))]
    if let Some(sender) = ON_CONTENTION.take()
        && matches!(SPAWN.try_lock(), Err(std::sync::TryLockError::WouldBlock))
    {
        let _ = sender.send(());
    }
    SPAWN
        .lock()
        .map_err(|_| io::Error::other("process spawn gate poisoned"))
}

/// Serialize only process creation with native PTY descriptor setup, never child I/O or waits.
pub fn spawn(command: &mut std::process::Command) -> io::Result<std::process::Child> {
    let _guard = lock()?;
    command.spawn()
}
