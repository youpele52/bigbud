use crate::command::Invocation;
use crate::protocol::{InstallationProof, ToolId};

/// Each maker's own updater. Never a downloaded script, and never a channel switch.
pub(crate) fn update(proof: &InstallationProof, version: &str) -> Option<Invocation> {
    let args: &[&str] = match proof.tool {
        ToolId::ClaudeCode
        | ToolId::Devin
        | ToolId::Cursor
        | ToolId::Antigravity
        | ToolId::OhMyPi
        | ToolId::Copilot => &["update"],
        ToolId::Pi => &["update", "self"],
        ToolId::OpenCode => &["upgrade", version, "--method", "curl"],
        ToolId::MuseCode => &[],
        _ => return None,
    };
    let env: &[(&'static str, &str)] = match proof.tool {
        // Without a terminal, a sign-in request must end the update instead of waiting.
        ToolId::MuseCode => &[("MUSE_LAUNCHER_INSTALL", "1"), ("MUSE_LOGIN", "0")],
        _ => &[("NO_COLOR", "1")],
    };
    Some(Invocation::new(&proof.launcher_path, args).env(env))
}
