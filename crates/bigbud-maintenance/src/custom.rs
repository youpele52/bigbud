//! A command the user typed to update a tool. bigbud runs it exactly as typed, once, and judges
//! it by its exit code and by the version the tool reports afterwards.

#[path = "custom.hidden.rs"]
mod hidden;

use crate::command::Invocation;
use crate::context::Context;
use crate::evidence::{digest, digest_of, file_identity};
use crate::operation::redact_command;
use crate::probe;
use crate::protocol::{
    Candidate, IdentifyInput, InstallationProof, InstallerKind, ToolId, UpdateStyle,
};
use crate::route::Found;
pub(crate) use hidden::hide_values;
use std::path::{Path, PathBuf};

/// Stands in for a version nobody knows before the command has run.
pub(crate) const LATEST: &str = "latest";
/// In characters, as the form that saves the command counts them.
const MAX_COMMAND: usize = 2_000;
const SOURCE: &str = "user_command";

pub(crate) fn discover(
    context: &Context,
    input: &IdentifyInput,
    command: &str,
) -> Result<Found, &'static str> {
    if command.trim().is_empty() || command.chars().count() > MAX_COMMAND || command.contains('\0')
    {
        return Err("command_invalid");
    }
    let target = target(input)?;
    let program = Path::new(&input.launcher_path);
    let limit = context.limits.identify;
    let version = target
        .as_ref()
        .and_then(|_| probe::own_version(context, input.tool, program, limit));
    let manager = manager(context, command);
    let evidence_digest = digest_of(&(
        command,
        &manager,
        &target,
        target.as_deref().and_then(file_identity),
        &version,
    ))?;
    let path = |path: Option<PathBuf>| path.map(|path| path.to_string_lossy().into_owned());
    Ok(Found {
        proof: InstallationProof {
            installation_id: input.installation_id.clone(),
            tool: input.tool,
            installer: InstallerKind::UserCommand,
            launcher_path: input.launcher_path.clone(),
            canonical_target: path(target).unwrap_or_default(),
            observed_version: version,
            package_id: None,
            manager_path: path(manager),
            manager_identity: None,
            source: Some(SOURCE.to_owned()),
            scope: None,
            prefix: None,
            channel: Some(SOURCE.to_owned()),
            pinned: false,
            ownership_proof: "user_command_v1".to_owned(),
            evidence_digest,
            // Nothing in bigbud depends on a tool the user added, so nothing has to wait for it.
            update_style: Some(if input.tool == ToolId::Custom {
                UpdateStyle::SideBySide
            } else {
                UpdateStyle::InPlace
            }),
            user_command: Some(command.to_owned()),
        },
        label: "Your command",
        reason: None,
        release: None,
        updates_disabled: false,
    })
}

/// The program behind the tool. A tool the user added may have none.
fn target(input: &IdentifyInput) -> Result<Option<PathBuf>, &'static str> {
    if input.installation_id.trim().is_empty() {
        return Err("invalid_path");
    }
    if input.launcher_path.is_empty() && input.tool == ToolId::Custom {
        return Ok(None);
    }
    let launcher = Path::new(&input.launcher_path);
    if !launcher.is_absolute() {
        return Err("invalid_path");
    }
    let target = launcher.canonicalize().map_err(|_| "missing")?;
    target.is_file().then_some(Some(target)).ok_or("missing")
}

/// The installer the command starts with, so that it never runs beside bigbud's own update
/// through the same one.
fn manager(context: &Context, command: &str) -> Option<PathBuf> {
    let word = first_program(command)?;
    let program = if word.contains('/') {
        PathBuf::from(word)
    } else {
        context.find(word)?
    };
    program.canonicalize().ok()
}

fn first_program(command: &str) -> Option<&str> {
    command
        .split_whitespace()
        .map(|word| word.trim_matches(['"', '\'']))
        .find(|word| !word.contains('=') && *word != "env")
}

/// There is no release source to ask, so the command is always on offer.
pub(crate) fn offer(proof: &InstallationProof) -> Result<Candidate, &'static str> {
    let command = proof.user_command.as_deref().ok_or("identity_changed")?;
    Ok(Candidate {
        version: LATEST.to_owned(),
        digest: digest(command.as_bytes()),
        source: SOURCE.to_owned(),
        channel: SOURCE.to_owned(),
        compatible: true,
        pinned: false,
        exact_package_id: None,
    })
}

/// Where the shell around the command writes how it ended, inside the folder it starts in. That
/// shell outlives a crashed worker, so the exit code is not lost with it.
const EXIT_FILE: &str = ".bigbud-command-exit";

pub(crate) fn update(context: &Context, proof: &InstallationProof) -> Option<Invocation> {
    let command = proof.user_command.as_deref()?;
    // The command runs in a shell of its own, exactly as typed; this one only keeps its exit code.
    let record = format!(r#"/bin/sh -c "$1"; code=$?; echo "$code" > {EXIT_FILE}; exit "$code""#);
    let mut invocation = Invocation::new("/bin/sh", &["-c", &record, "sh", command]).env(&[
        ("NO_COLOR", "1"),
        ("NONINTERACTIVE", "1"),
        // Homebrew would otherwise wait for an answer that cannot come.
        ("HOMEBREW_NO_ASK", "1"),
    ]);
    invocation.env.extend(context.tool_homes.clone());
    Some(invocation)
}

/// The exit code the shell recorded in `folder`. None when it never finished.
pub(crate) fn exit_code(folder: &Path) -> Option<i32> {
    let text = std::fs::read_to_string(folder.join(EXIT_FILE)).ok()?;
    text.trim().parse().ok()
}

/// What a repair prompt may say about it: the program it starts with and nothing else. Nobody can
/// tell a password from any other word of a command. Settings shows the user the whole command.
pub(crate) fn shown(context: &Context, proof: &InstallationProof) -> Vec<String> {
    let command = proof.user_command.as_deref().unwrap_or_default();
    let program = first_program(command).map(|word| redact_command(context, word));
    let more = command.split_whitespace().nth(1).map(|_| "…".to_owned());
    program.into_iter().chain(more).collect()
}

#[cfg(test)]
#[cfg(unix)]
#[path = "custom.tests.rs"]
mod tests;
