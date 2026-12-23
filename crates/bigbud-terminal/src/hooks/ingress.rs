//! Authenticated, bounded local-socket (`AF_UNIX`) ingress for normalized terminal-hook facts.
//!
//! The owner must create the socket under an existing owner-only runtime directory.
//! Dropping `Ingress` stops its listener and revokes all launch capabilities. Each client sends
//! one fixed request, then shuts down its write side before waiting for the one-byte reply.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, TryRecvError};

#[path = "ingress/listener.rs"]
mod listener;
#[path = "ingress/sender.rs"]
mod sender;

pub use listener::{MAX_CONCURRENT_CONNECTIONS, MAX_REGISTERED_LAUNCHES};
pub use sender::send;

const EVENT_QUEUE_CAPACITY: usize = 128;

/// An authenticated normalized fact, bound to a registered pane and launch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IngressEvent {
    pub pane: u64,
    pub launch: u64,
    pub fact: crate::hooks::Fact,
}

pub(crate) struct QueuedEvent {
    pub event: IngressEvent,
    pub registration: u64,
}

/// The capability is intentionally redacted from formatting and must not be logged.
#[derive(Clone)]
pub struct LaunchCredential {
    pane: u64,
    launch: u64,
    token: [u8; 32],
}

impl LaunchCredential {
    pub fn pane(&self) -> u64 {
        self.pane
    }

    pub fn launch(&self) -> u64 {
        self.launch
    }

    /// Hex encoding suitable for a private child environment variable.
    pub fn capability_hex(&self) -> String {
        let mut encoded = String::with_capacity(self.token.len() * 2);
        for byte in self.token {
            use std::fmt::Write as _;
            // Writing into a pre-sized String cannot fail.
            let _ = write!(encoded, "{byte:02x}");
        }
        encoded
    }
}

impl std::fmt::Debug for LaunchCredential {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LaunchCredential")
            .field("pane", &self.pane)
            .field("launch", &self.launch)
            .field("capability", &"[REDACTED]")
            .finish()
    }
}

/// A running local ingress listener. Construction starts its explicitly owned listener thread.
pub struct Ingress {
    path: PathBuf,
    receiver: Mutex<Receiver<QueuedEvent>>,
    platform: listener::RunningIngress,
}

impl Ingress {
    /// Bind a private socket inside an existing owner-only directory.
    pub fn bind(socket_path: impl AsRef<Path>) -> io::Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(EVENT_QUEUE_CAPACITY);
        let path = socket_path.as_ref().to_path_buf();
        let platform = listener::RunningIngress::bind(&path, sender)?;
        Ok(Self {
            path,
            receiver: Mutex::new(receiver),
            platform,
        })
    }

    pub fn socket_path(&self) -> &Path {
        &self.path
    }

    /// Register or replace the single authoritative launch for a pane.
    /// Replacing a pane binding invalidates the prior capability immediately.
    pub fn register(&self, pane: u64, launch: u64) -> io::Result<LaunchCredential> {
        self.platform.register(pane, launch)
    }

    /// Revoke only the exact pane/launch binding, leaving a replacement untouched.
    pub fn revoke(&self, pane: u64, launch: u64) -> bool {
        self.platform.revoke(pane, launch)
    }

    /// Retrieve the next admitted event without waiting or allocating an unbounded queue.
    pub fn try_recv(&self) -> io::Result<Option<IngressEvent>> {
        let receiver = self
            .receiver
            .lock()
            .map_err(|_| io::Error::other("terminal ingress receiver poisoned"))?;
        loop {
            match receiver.try_recv() {
                Ok(queued)
                    if self.platform.is_current(
                        queued.event.pane,
                        queued.event.launch,
                        queued.registration,
                    )? =>
                {
                    return Ok(Some(queued.event));
                }
                Ok(_) => continue,
                Err(TryRecvError::Empty | TryRecvError::Disconnected) => return Ok(None),
            }
        }
    }

    /// Keep the platform owner field explicit; its drop joins the listener and workers.
    pub fn is_running(&self) -> bool {
        self.platform.is_running()
    }
}

#[cfg(all(test, unix))]
#[path = "ingress.tests.rs"]
mod tests;
