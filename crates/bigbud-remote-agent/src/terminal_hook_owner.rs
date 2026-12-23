//! Owner-side integration for normalized terminal facts, independent of provider payloads.
#[path = "terminal_hook_callback.rs"]
mod callback;
#[path = "terminal_hook_callback.event.rs"]
mod callback_event;
#[path = "terminal_hook_callback.producer.rs"]
mod callback_producer;
#[path = "terminal_hook_input.rs"]
mod input;
#[path = "terminal_hook_omp.rs"]
mod omp;
#[path = "terminal_hook_claude.rs"]
mod terminal_hook_claude;
#[path = "terminal_hook_codex.rs"]
mod terminal_hook_codex;
#[path = "terminal_hook_codex_overlay.rs"]
mod terminal_hook_codex_overlay;
#[path = "terminal_hook_copilot.rs"]
mod terminal_hook_copilot;
#[path = "terminal_hook_correlation.rs"]
mod terminal_hook_correlation;
#[path = "terminal_hook_opencode.rs"]
mod terminal_hook_opencode;
#[path = "terminal_hook_overlay.rs"]
mod terminal_hook_overlay;

use bigbud_terminal::hooks::ingress::{Ingress, LaunchCredential};
use bigbud_terminal::hooks::{Observation, Snapshot, Update};
use std::collections::HashMap;
use std::io;
use std::path::Path;

pub struct HookOwner {
    pi: Option<omp::Extension>,
    omp: Option<omp::Extension>,
    ingress: Ingress,
    callback: callback::CallbackIngress,
    panes: HashMap<u64, (u64, Observation)>,
}

pub use callback_producer::Source as CallbackSource;
pub use omp::interactive as interactive_omp;

pub fn run_claude_callback() -> io::Result<()> {
    callback_producer::run_callback(CallbackSource::ClaudeHook)
}

/// Run one provider callback. Always succeeds with no output; failures only lose observation.
pub fn run_callback(source: CallbackSource) -> io::Result<()> {
    callback_producer::run_callback(source)
}

pub fn claude_settings(helper: &Path, args: &[std::ffi::OsString]) -> Option<serde_json::Value> {
    terminal_hook_overlay::claude_settings(helper, args)
}

/// The helper invocation for provider hook command strings: POSIX single quotes on Unix,
/// double quotes on Windows (cmd, PowerShell and Git Bash all accept them). `None` for a path
/// the quoting cannot carry safely.
pub fn helper_command(helper: &Path, arguments: &str) -> Option<String> {
    let helper = helper
        .to_str()
        .filter(|path| helper.is_absolute() && !path.chars().any(char::is_control))?;
    if cfg!(windows) {
        (!helper.contains('"')).then(|| format!("\"{helper}\" {arguments}"))
    } else {
        Some(format!("'{}' {arguments}", helper.replace('\'', "'\"'\"'")))
    }
}

/// Full provider child argv: bigbud's launch-scoped options, then the user's argv unchanged.
pub fn provider_launch_args(
    provider: &str,
    helper: &Path,
    args: &[std::ffi::OsString],
    codex_home: Option<&Path>,
    cwd: Option<&Path>,
) -> Option<Vec<String>> {
    let mut prefix = match provider {
        "claude" => {
            let settings = terminal_hook_overlay::claude_settings(helper, args)?;
            vec!["--settings".to_owned(), settings.to_string()]
        }
        "codex" => {
            let user = terminal_hook_codex_overlay::UserCodexConfig::read(codex_home, cwd);
            terminal_hook_codex_overlay::codex_args(helper, args, &user)?
        }
        // Copilot reads its opt-in hook file; the launch only adds the hook environment.
        "copilot" | "opencode" => Vec::new(),
        _ => return None,
    };
    for arg in args {
        prefix.push(arg.to_str()?.to_owned());
    }
    Some(prefix)
}

impl HookOwner {
    pub fn extension_launch_args(
        &mut self,
        provider: &str,
        args: &[std::ffi::OsString],
    ) -> Option<Vec<String>> {
        let mut launch = omp::prefix(self, provider, args)?;
        for arg in args {
            launch.push(arg.to_str()?.to_owned());
        }
        Some(launch)
    }

    pub fn bind(path: &Path) -> io::Result<Self> {
        let ingress = Ingress::bind(path)?;
        let callback_path = path.with_extension("cb");
        let callback = callback::CallbackIngress::bind(&callback_path, path.to_path_buf())?;
        Ok(Self {
            pi: None,
            omp: None,
            ingress,
            callback,
            panes: HashMap::new(),
        })
    }

    pub fn claude_session_id(&self, pane: u64, launch: u64) -> Option<String> {
        self.callback.session_id(pane, launch)
    }

    pub fn callback_socket(&self) -> &Path {
        self.callback.path()
    }

    pub fn register(
        &mut self,
        pane: u64,
        launch: u64,
        completion_only: bool,
    ) -> io::Result<LaunchCredential> {
        if self
            .panes
            .get(&pane)
            .is_some_and(|(current, _)| *current == launch)
        {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "launch already registered",
            ));
        }
        let credential = self.ingress.register(pane, launch)?;
        if let Err(error) = self
            .callback
            .register(pane, launch, &credential.capability_hex())
        {
            self.ingress.revoke(pane, launch);
            return Err(error);
        }
        let state = if completion_only {
            Observation::completion_only(launch)
        } else {
            Observation::new(launch)
        };
        self.panes.insert(pane, (launch, state));
        Ok(credential)
    }

    pub fn revoke(&mut self, pane: u64, launch: u64) -> bool {
        if self
            .panes
            .get(&pane)
            .is_some_and(|(current, _)| *current == launch)
        {
            let revoked = self.ingress.revoke(pane, launch);
            self.callback.revoke(pane, launch);
            self.panes.remove(&pane);
            return revoked;
        }
        false
    }

    pub fn snapshot(&self, pane: u64) -> Option<(u64, Snapshot)> {
        self.panes
            .get(&pane)
            .map(|(launch, state)| (*launch, state.snapshot()))
    }

    /// Bound work per call even when stale events or a flood fill the ingress queue.
    pub fn next_update(&mut self) -> io::Result<Option<(u64, u64, Update)>> {
        for _ in 0..128 {
            let Some(event) = self.ingress.try_recv()? else {
                break;
            };
            if let Some((_, state)) = self.panes.get_mut(&event.pane)
                && let Some(update) = state.apply(event.launch, event.fact)
            {
                return Ok(Some((event.pane, event.launch, update)));
            }
        }
        Ok(None)
    }
}

#[cfg(all(test, unix))]
#[path = "terminal_hook_owner.tests.rs"]
mod tests;
