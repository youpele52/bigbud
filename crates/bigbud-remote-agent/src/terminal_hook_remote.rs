//! Agent hooks for PTYs owned by this agent on a remote host (`terminal.agent-status` 1.0).
//!
//! One runtime per agent process, started by the first hook-enabled PTY: the provider hook
//! owner (reducer and authenticated ingress), a private launch broker for the shell wrappers,
//! and a poll thread that turns reduced snapshots into `TerminalAgentStatus` frames for the
//! PTY's subscribers. Observation failures never affect the PTY itself.
//!
//! A marker-only PTY (`terminal.shell-integration` 1.0) shares the private directory for its
//! files but never starts or touches this runtime.
#[path = "terminal_hook_remote.broker.rs"]
mod broker;
#[path = "terminal_hook_remote.files.rs"]
pub mod files;

use crate::terminal_hook_owner::HookOwner;
use bigbud_protocol::v1;
use bigbud_terminal::hooks::Status;
use std::collections::HashMap;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const POLL_INTERVAL: Duration = Duration::from_millis(100);
const MAX_PANES: usize = 256;

pub type StatusSink = Box<dyn Fn(&str, v1::Frame) + Send + Sync>;

struct Pane {
    pty_id: String,
    token: String,
    launch: Option<(u64, String)>,
}

pub(crate) struct Runtime {
    dir: PathBuf,
    owner: HookOwner,
    panes: HashMap<u64, Pane>,
    by_pty: HashMap<String, u64>,
    next: u64,
}

static PRIVATE_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
static RUNTIME: OnceLock<Option<Arc<Mutex<Runtime>>>> = OnceLock::new();
static SINK: Mutex<Option<StatusSink>> = Mutex::new(None);

/// Tests that install the process-global status sink run one at a time.
#[cfg(test)]
pub(crate) static SINK_TEST_LOCK: Mutex<()> = Mutex::new(());

/// The supervisor routes status frames to the PTY's current subscribers.
pub fn set_status_sink(sink: StatusSink) {
    if let Ok(mut current) = SINK.lock() {
        *current = Some(sink);
    }
}

fn runtime_dir() -> std::io::Result<PathBuf> {
    // SAFETY: `geteuid` has no preconditions and cannot fail.
    let uid = unsafe { libc::geteuid() };
    // exec preserves the PID but not the listeners. Never reuse or unlink another
    // runtime's socket paths, even after an in-place host upgrade.
    let nonce = broker::new_token().ok_or_else(|| std::io::Error::other("hook directory nonce"))?;
    let dir = PathBuf::from(format!("/tmp/bbh-{uid}-{}-{nonce:.16}", std::process::id()));
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    let metadata = std::fs::symlink_metadata(&dir)?;
    if !metadata.is_dir() || metadata.uid() != uid || metadata.mode() & 0o077 != 0 {
        return Err(std::io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

/// This process's owner-only directory, created once for hook and marker-only panes alike.
fn private_dir() -> Option<&'static PathBuf> {
    PRIVATE_DIR.get_or_init(|| runtime_dir().ok()).as_ref()
}

fn runtime() -> Option<Arc<Mutex<Runtime>>> {
    RUNTIME
        .get_or_init(|| {
            let dir = private_dir()?.clone();
            let owner = HookOwner::bind(&dir.join("c")).ok()?;
            let runtime = Arc::new(Mutex::new(Runtime {
                dir: dir.clone(),
                owner,
                panes: HashMap::new(),
                by_pty: HashMap::new(),
                next: 1,
            }));
            broker::start(&dir.join("l"), Arc::clone(&runtime)).ok()?;
            let poller = Arc::clone(&runtime);
            std::thread::Builder::new()
                .name("terminal-hook-status".to_owned())
                .spawn(move || poll_loop(&poller))
                .ok()?;
            Some(runtime)
        })
        .clone()
}

/// Extra environment for a hook-enabled PTY, or `None` to launch it uninstrumented.
pub fn prepare_pane(
    pty_id: &str,
    hooks: &v1::TerminalAgentHooks,
    base: &HashMap<String, String>,
) -> Option<Vec<(String, String)>> {
    let runtime = runtime()?;
    let mut runtime = runtime.lock().ok()?;
    if runtime.panes.len() >= MAX_PANES || runtime.by_pty.contains_key(pty_id) {
        return None;
    }
    let integration = files::install(&runtime.dir, &hooks.files).ok()?;
    let mut env = files::environment(&integration, base)?;
    let pane = runtime.next;
    runtime.next = runtime.next.checked_add(1)?;
    let token = broker::new_token()?;
    env.push((
        "BIGBUD_TERMINAL_LAUNCH_SOCKET".to_owned(),
        runtime.dir.join("l").to_str()?.to_owned(),
    ));
    env.push(("BIGBUD_TERMINAL_LAUNCH_TOKEN".to_owned(), token.clone()));
    env.push((
        "BIGBUD_TERMINAL_LAUNCHER_BINARY".to_owned(),
        std::env::current_exe().ok()?.to_str()?.to_owned(),
    ));
    runtime.by_pty.insert(pty_id.to_owned(), pane);
    runtime.panes.insert(
        pane,
        Pane {
            pty_id: pty_id.to_owned(),
            token,
            launch: None,
        },
    );
    Some(env)
}

/// Extra environment for a marker-only PTY, or `None` to launch it uninstrumented. Installs the
/// files and sets only the marker variables: no hook owner, broker, launch token or pane slot,
/// so there is nothing to release and no upgrade to inhibit.
pub fn prepare_markers(
    integration: &v1::TerminalShellIntegration,
    base: &HashMap<String, String>,
) -> Option<Vec<(String, String)>> {
    let dir = files::install(private_dir()?, &integration.files).ok()?;
    files::marker_environment(&dir, base)
}

/// The upgrading supervisor holds the frozen session through exec, excluding PTY creation.
/// The separate SSH relay process never upgrades. Brokers can only launch for registered
/// panes; release revokes their credentials under this same lock. Idle sockets are CLOEXEC.
pub(crate) fn active() -> bool {
    RUNTIME
        .get()
        .and_then(Option::as_ref)
        .is_some_and(|runtime| {
            runtime.lock().map_or(true, |runtime| {
                !runtime.by_pty.is_empty() || !runtime.panes.is_empty()
            })
        })
}

/// Retire the pane's registration and any live launch. Running agents are not touched.
pub fn release_pane(pty_id: &str) {
    let Some(runtime) = RUNTIME.get().cloned().flatten() else {
        return;
    };
    let Ok(mut runtime) = runtime.lock() else {
        return;
    };
    if let Some(pane) = runtime.by_pty.remove(pty_id)
        && let Some(Pane {
            launch: Some((launch, _)),
            ..
        }) = runtime.panes.remove(&pane)
    {
        runtime.owner.revoke(pane, launch);
    }
}

fn state(status: Status) -> &'static str {
    match status {
        Status::Unknown => "unknown",
        Status::Idle => "idle",
        Status::Working => "working",
        Status::NeedsApproval => "needs-approval",
        Status::NeedsInput => "needs-input",
        Status::Finished => "finished",
        Status::Error => "error",
    }
}

pub(crate) fn attach_snapshot(pty_id: &str) -> Option<v1::Frame> {
    let runtime = RUNTIME.get()?.as_ref()?.lock().ok()?;
    let pane = runtime.by_pty.get(pty_id)?;
    let (launch, snapshot) = runtime.owner.snapshot(*pane)?;
    let (current, provider) = runtime.panes.get(pane)?.launch.as_ref()?;
    if *current != launch || snapshot.revision == 0 {
        return None;
    }
    Some(v1::Frame {
        payload: Some(v1::frame::Payload::TerminalAgentStatus(
            v1::TerminalAgentStatus {
                pty_id: pty_id.to_owned(),
                launch,
                revision: snapshot.revision,
                state: state(snapshot.status).to_owned(),
                completed_turn: 0,
                provider: provider.clone(),
            },
        )),
    })
}

fn poll_once(runtime: &Mutex<Runtime>) -> Vec<(String, v1::Frame)> {
    let Ok(mut runtime) = runtime.lock() else {
        return Vec::new();
    };
    let mut frames = Vec::new();
    while let Ok(Some((pane, launch, update))) = runtime.owner.next_update() {
        let Some(entry) = runtime.panes.get_mut(&pane) else {
            continue;
        };
        let Some((current, provider)) = entry.launch.clone() else {
            continue;
        };
        if current != launch {
            continue;
        }
        let pty_id = entry.pty_id.clone();
        if update.snapshot.status == Status::Unknown {
            // The provider session ended: retire the launch, keep the pane registered.
            entry.launch = None;
            runtime.owner.revoke(pane, launch);
        }
        frames.push((
            pty_id.clone(),
            v1::Frame {
                payload: Some(v1::frame::Payload::TerminalAgentStatus(
                    v1::TerminalAgentStatus {
                        pty_id,
                        launch,
                        revision: update.snapshot.revision,
                        state: state(update.snapshot.status).to_owned(),
                        completed_turn: update.completed_turn.unwrap_or(0),
                        provider,
                    },
                )),
            },
        ));
        if frames.len() >= 128 {
            break;
        }
    }
    frames
}

fn poll_loop(runtime: &Mutex<Runtime>) {
    loop {
        let frames = poll_once(runtime);
        if frames.is_empty() {
            std::thread::sleep(POLL_INTERVAL);
            continue;
        }
        if let Ok(sink) = SINK.lock()
            && let Some(sink) = sink.as_ref()
        {
            for (pty_id, frame) in frames {
                sink(&pty_id, frame);
            }
        }
    }
}

#[cfg(test)]
#[path = "terminal_hook_remote.tests.rs"]
mod tests;
