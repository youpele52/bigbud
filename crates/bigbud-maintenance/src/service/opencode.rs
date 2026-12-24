//! OpenCode's shared background service.

use crate::command::Invocation;
use crate::protocol::InstallationProof;
use bigbud_system::process_usage::ProcessUse;

/// `opencode serve --service`, whoever started it.
pub(super) fn matches(process: &ProcessUse) -> bool {
    let has = |word: &str| process.arguments.iter().any(|argument| argument == word);
    has("serve") && has("--service")
}

pub(super) fn restart_command(proof: &InstallationProof) -> Invocation {
    Invocation::new(&proof.launcher_path, &["service", "restart"])
}
