//! Private callback transport for an explicitly instrumented Claude launch.
use super::terminal_hook_correlation::Correlation;
use bigbud_terminal::hooks::local_socket::{self, LocalListener, LocalStream, SocketIdentity};
use bigbud_terminal::hooks::{Fact, frame::Frame, ingress};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub(super) const TOKEN_BYTES: usize = 32;
pub(super) const HEADER_BYTES: usize = TOKEN_BYTES + 8 + 8 + 2;
const MAX_EVENT_BYTES: usize = 3 + 128 + 128;
const MAX_CLIENTS: usize = 32;
pub(super) const BUDGET: Duration = Duration::from_millis(500);
pub(super) const INPUT_BUDGET: Duration = Duration::from_millis(400);
type Bindings = Arc<Mutex<HashMap<u64, (u64, [u8; TOKEN_BYTES], Correlation)>>>;

pub(super) struct CallbackIngress {
    bindings: Bindings,
    stopping: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    path: PathBuf,
    identity: SocketIdentity,
}

impl CallbackIngress {
    pub(super) fn bind(path: &Path, fact_socket: PathBuf) -> io::Result<Self> {
        let (listener, identity) = local_socket::bind_private(path)?;
        let bindings = Arc::new(Mutex::new(HashMap::new()));
        let stopping = Arc::new(AtomicBool::new(false));
        let thread_bindings = Arc::clone(&bindings);
        let thread_stopping = Arc::clone(&stopping);
        let worker = match thread::Builder::new()
            .name("terminal-hook-claude".into())
            .spawn(move || run_listener(listener, fact_socket, thread_bindings, thread_stopping))
        {
            Ok(worker) => worker,
            Err(error) => {
                local_socket::remove_private(path, identity);
                return Err(error);
            }
        };
        Ok(Self {
            bindings,
            stopping,
            worker: Some(worker),
            path: path.to_path_buf(),
            identity,
        })
    }

    pub(super) fn register(&self, pane: u64, launch: u64, token: &str) -> io::Result<()> {
        let token = decode_token(token)?;
        self.bindings
            .lock()
            .map_err(|_| poisoned())?
            .insert(pane, (launch, token, Correlation::default()));
        Ok(())
    }

    pub(super) fn revoke(&self, pane: u64, launch: u64) {
        if let Ok(mut bindings) = self.bindings.lock()
            && bindings
                .get(&pane)
                .is_some_and(|(current, _, _)| *current == launch)
        {
            bindings.remove(&pane);
        }
    }

    pub(super) fn session_id(&self, pane: u64, launch: u64) -> Option<String> {
        let bindings = self.bindings.lock().ok()?;
        let (current, _, correlation) = bindings.get(&pane)?;
        if *current != launch {
            return None;
        }
        correlation.session_id().map(str::to_owned)
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for CallbackIngress {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        local_socket::remove_private(&self.path, self.identity);
    }
}

fn run_listener(
    listener: LocalListener,
    fact_socket: PathBuf,
    bindings: Bindings,
    stopping: Arc<AtomicBool>,
) {
    let mut clients: Vec<JoinHandle<()>> = Vec::with_capacity(MAX_CLIENTS);
    while !stopping.load(Ordering::Acquire) {
        clients = clients
            .into_iter()
            .filter_map(|client| {
                if client.is_finished() {
                    let _ = client.join();
                    None
                } else {
                    Some(client)
                }
            })
            .collect();
        match listener.accept() {
            Ok(mut stream) if clients.len() < MAX_CLIENTS => {
                let bindings = Arc::clone(&bindings);
                let socket = fact_socket.clone();
                if let Ok(client) = thread::Builder::new()
                    .name("terminal-hook-callback-client".into())
                    .spawn(move || {
                        let _ = handle_callback(&mut stream, &socket, &bindings);
                    })
                {
                    clients.push(client);
                }
            }
            Ok(mut stream) => {
                let _ = stream.write_all_before(&[0], Instant::now() + BUDGET);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(5))
            }
            Err(_) => thread::sleep(Duration::from_millis(5)),
        }
    }
    for client in clients {
        let _ = client.join();
    }
}

fn handle_callback(
    stream: &mut LocalStream,
    fact_socket: &Path,
    bindings: &Bindings,
) -> io::Result<()> {
    let deadline = Instant::now() + BUDGET;
    let mut header = [0; HEADER_BYTES];
    stream.read_exact_before(&mut header, deadline)?;
    let (token, coordinates) = header.split_at(TOKEN_BYTES);
    let token: [u8; TOKEN_BYTES] = token.try_into().map_err(|_| invalid())?;
    let (pane, remainder) = coordinates.split_at(8);
    let pane = u64::from_be_bytes(pane.try_into().map_err(|_| invalid())?);
    let (launch, event_len) = remainder.split_at(8);
    let launch = u64::from_be_bytes(launch.try_into().map_err(|_| invalid())?);
    let event_len = usize::from(u16::from_be_bytes(
        event_len.try_into().map_err(|_| invalid())?,
    ));
    if !(2..=MAX_EVENT_BYTES).contains(&event_len) {
        return acknowledge(stream, false);
    }
    let mut bytes = vec![0; event_len];
    stream.read_exact_before(&mut bytes, deadline)?;
    let Some(event) = super::callback_event::decode_event(&bytes) else {
        return acknowledge(stream, false);
    };
    let fact = {
        let mut bindings = bindings.lock().map_err(|_| poisoned())?;
        let Some((current_launch, current_token, correlation)) = bindings.get_mut(&pane) else {
            return acknowledge(stream, false);
        };
        if *current_launch != launch || !constant_time_eq(&token, current_token) {
            return acknowledge(stream, false);
        }
        correlation.accept(event).map(Fact::from)
    };
    let Some(fact) = fact else {
        return acknowledge(stream, false);
    };
    if Instant::now() >= deadline {
        return acknowledge(stream, false);
    }
    let accepted =
        ingress::send(fact_socket, &hex_token(&token), Frame { launch, fact }).unwrap_or(false);
    acknowledge(stream, accepted)
}

fn acknowledge(stream: &mut LocalStream, accepted: bool) -> io::Result<()> {
    stream.write_all_before(&[u8::from(accepted)], Instant::now() + BUDGET)
}

pub(super) fn decode_token(encoded: &str) -> io::Result<[u8; TOKEN_BYTES]> {
    if encoded.len() != TOKEN_BYTES * 2 {
        return Err(invalid());
    }
    let mut token = [0; TOKEN_BYTES];
    for (index, pair) in encoded.as_bytes().chunks_exact(2).enumerate() {
        let high = pair
            .first()
            .and_then(|byte| hex(*byte))
            .ok_or_else(invalid)?;
        let low = pair
            .get(1)
            .and_then(|byte| hex(*byte))
            .ok_or_else(invalid)?;
        let Some(slot) = token.get_mut(index) else {
            return Err(invalid());
        };
        *slot = (high << 4) | low;
    }
    Ok(token)
}
fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}
fn hex_token(token: &[u8; TOKEN_BYTES]) -> String {
    token.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}
pub(super) fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid terminal callback")
}
fn poisoned() -> io::Error {
    io::Error::other("terminal callback state poisoned")
}
