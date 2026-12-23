use super::{IngressEvent, LaunchCredential, QueuedEvent};
use crate::hooks::frame::{FRAME_BYTES, Frame};
use crate::hooks::local_socket::{self, LocalListener, LocalStream};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const TOKEN_BYTES: usize = 32;
const REQUEST_BYTES: usize = TOKEN_BYTES + FRAME_BYTES;
const CONNECTION_DEADLINE: Duration = Duration::from_millis(100);
const ACCEPT_POLL: Duration = Duration::from_millis(5);
const FRAME_LIMIT: usize = 4 * 1024;

pub const MAX_CONCURRENT_CONNECTIONS: usize = 32;
pub const MAX_REGISTERED_LAUNCHES: usize = 256;

type Launches = HashMap<u64, LaunchBinding>;

struct LaunchBinding {
    launch: u64,
    token: [u8; TOKEN_BYTES],
    registration: u64,
}

struct Shared {
    launches: Mutex<Launches>,
    sender: SyncSender<QueuedEvent>,
    stopping: AtomicBool,
    next_registration: std::sync::atomic::AtomicU64,
}

pub struct RunningIngress {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
    socket_path: PathBuf,
    socket_identity: local_socket::SocketIdentity,
}

impl RunningIngress {
    pub fn bind(path: &Path, sender: SyncSender<QueuedEvent>) -> io::Result<Self> {
        let (listener, identity) = local_socket::bind_private(path)?;
        let shared = Arc::new(Shared {
            launches: Mutex::new(HashMap::new()),
            sender,
            stopping: AtomicBool::new(false),
            next_registration: std::sync::atomic::AtomicU64::new(1),
        });
        let thread_shared = Arc::clone(&shared);
        let thread = match thread::Builder::new()
            .name("terminal-hook-ingress".to_owned())
            .spawn(move || run_listener(listener, thread_shared))
        {
            Ok(thread) => thread,
            Err(error) => {
                local_socket::remove_private(path, identity);
                return Err(error);
            }
        };
        Ok(Self {
            shared,
            thread: Some(thread),
            socket_path: path.to_path_buf(),
            socket_identity: identity,
        })
    }

    pub fn register(&self, pane: u64, launch: u64) -> io::Result<LaunchCredential> {
        let token = random_token()?;
        let registration = self
            .shared
            .next_registration
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
                value.checked_add(1)
            })
            .map_err(|_| io::Error::other("terminal ingress registration IDs exhausted"))?;
        let mut launches = self.shared.launches.lock().map_err(|_| poisoned())?;
        if !launches.contains_key(&pane) && launches.len() >= MAX_REGISTERED_LAUNCHES {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "terminal ingress launch capacity reached",
            ));
        }
        launches.insert(
            pane,
            LaunchBinding {
                launch,
                token,
                registration,
            },
        );
        Ok(LaunchCredential {
            pane,
            launch,
            token,
        })
    }

    pub fn revoke(&self, pane: u64, launch: u64) -> bool {
        let Ok(mut launches) = self.shared.launches.lock() else {
            return false;
        };
        if launches
            .get(&pane)
            .is_some_and(|binding| binding.launch == launch)
        {
            launches.remove(&pane);
            true
        } else {
            false
        }
    }

    pub fn is_running(&self) -> bool {
        self.thread
            .as_ref()
            .is_some_and(|thread| !thread.is_finished())
    }

    pub fn is_current(&self, pane: u64, launch: u64, registration: u64) -> io::Result<bool> {
        let launches = self.shared.launches.lock().map_err(|_| poisoned())?;
        Ok(launches.get(&pane).is_some_and(|binding| {
            binding.launch == launch && binding.registration == registration
        }))
    }
}

impl Drop for RunningIngress {
    fn drop(&mut self) {
        self.shared.stopping.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        local_socket::remove_private(&self.socket_path, self.socket_identity);
    }
}

fn run_listener(listener: LocalListener, shared: Arc<Shared>) {
    let mut workers: Vec<JoinHandle<()>> = Vec::with_capacity(MAX_CONCURRENT_CONNECTIONS);
    while !shared.stopping.load(Ordering::Acquire) {
        let mut active = Vec::with_capacity(MAX_CONCURRENT_CONNECTIONS);
        for worker in workers.drain(..) {
            if worker.is_finished() {
                let _ = worker.join();
            } else {
                active.push(worker);
            }
        }
        workers = active;
        match listener.accept() {
            Ok(stream) if workers.len() < MAX_CONCURRENT_CONNECTIONS => {
                let worker_shared = Arc::clone(&shared);
                if let Ok(worker) = thread::Builder::new()
                    .name("terminal-hook-ingress-client".to_owned())
                    .spawn(move || handle_connection(stream, &worker_shared))
                {
                    workers.push(worker);
                }
            }
            Ok(mut stream) => {
                let _ = stream.write_all_before(&[0], Instant::now() + CONNECTION_DEADLINE);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(ACCEPT_POLL);
            }
            Err(_) => thread::sleep(ACCEPT_POLL),
        }
    }
    for worker in workers {
        let _ = worker.join();
    }
}

fn handle_connection(mut stream: LocalStream, shared: &Shared) {
    let deadline = Instant::now() + CONNECTION_DEADLINE;
    let mut token = [0u8; TOKEN_BYTES];
    let mut frame_bytes = [0u8; FRAME_BYTES];
    let refuse = |stream: &mut LocalStream| {
        let _ = stream.write_all_before(&[0], deadline);
    };
    if REQUEST_BYTES > FRAME_LIMIT
        || stream.read_exact_before(&mut token, deadline).is_err()
        || !known_token(shared, &token)
        || stream
            .read_exact_before(&mut frame_bytes, deadline)
            .is_err()
    {
        return refuse(&mut stream);
    }
    let Ok(frame) = Frame::read_from(frame_bytes.as_slice()) else {
        return refuse(&mut stream);
    };
    if stream.expect_end_before(deadline).is_err() {
        return refuse(&mut stream);
    }
    let reply = u8::from(admit(shared, &token, frame));
    let _ = stream.write_all_before(&[reply], deadline);
}

fn known_token(shared: &Shared, token: &[u8; TOKEN_BYTES]) -> bool {
    shared.launches.try_lock().is_ok_and(|launches| {
        launches.values().fold(false, |matched, binding| {
            matched | constant_time_equal(&binding.token, token)
        })
    })
}

fn admit(shared: &Shared, token: &[u8], frame: Frame) -> bool {
    let Ok(launches) = shared.launches.try_lock() else {
        return false;
    };
    let Some((pane, binding)) = launches.iter().find(|(_, binding)| {
        binding.launch == frame.launch && constant_time_equal(&binding.token, token)
    }) else {
        return false;
    };
    shared
        .sender
        .try_send(QueuedEvent {
            event: IngressEvent {
                pane: *pane,
                launch: binding.launch,
                fact: frame.fact,
            },
            registration: binding.registration,
        })
        .is_ok()
}

fn constant_time_equal(expected: &[u8; TOKEN_BYTES], candidate: &[u8]) -> bool {
    if candidate.len() != TOKEN_BYTES {
        return false;
    }
    expected
        .iter()
        .zip(candidate)
        .fold(0u8, |difference, (left, right)| difference | (left ^ right))
        == 0
}

fn random_token() -> io::Result<[u8; TOKEN_BYTES]> {
    let mut token = [0; TOKEN_BYTES];
    getrandom::fill(&mut token).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(token)
}

fn poisoned() -> io::Error {
    io::Error::other("terminal ingress launch table poisoned")
}
