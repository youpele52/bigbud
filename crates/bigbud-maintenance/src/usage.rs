//! Which running programs come from one installation.

use crate::context::Context;
use crate::packages::{launched_target, package_root};
use crate::protocol::{
    InstallationProof, InstallerKind, ToolId, UpdateStyle, Usage, UsageClass, UsedBy,
};
use crate::service;
use bigbud_system::process_usage::{ProcessTable, ProcessUse};
use std::path::{Path, PathBuf};

pub(crate) fn usage(context: &Context, proof: &InstallationProof, server_pid: u32) -> Usage {
    let Some(table) = ProcessTable::read() else {
        return Usage {
            confirmed: false,
            processes: Vec::new(),
        };
    };
    let own = std::process::id();
    let mut processes: Vec<UsedBy> = table
        .using(&roots(proof))
        .into_iter()
        // This worker's own version checks are over before an update starts.
        .filter(|process| process.pid != own && !table.is_descendant(process.pid, own))
        .map(|process| UsedBy {
            pid: process.pid,
            start_time: process.start_time,
            class: if service::is_service(context, proof, process) {
                UsageClass::ManagedService
            } else if table.is_descendant(process.pid, server_pid) {
                UsageClass::Bigbud
            } else {
                UsageClass::Other
            },
            name: process.name.clone(),
        })
        .collect();
    processes.sort_by_key(|process| process.pid);
    Usage {
        confirmed: !table.unresolved(names(proof.tool)),
        processes,
    }
}

/// Same-user processes started from this installation.
pub(crate) fn running(table: &ProcessTable, proof: &InstallationProof) -> Vec<ProcessUse> {
    let mut found: Vec<ProcessUse> = table.using(&roots(proof)).into_iter().cloned().collect();
    if matches!(
        proof.installer,
        InstallerKind::Native | InstallerKind::UserCommand
    ) && proof.update_style == Some(UpdateStyle::InPlace)
    {
        // The updater replaced the file these were started from.
        for name in names(proof.tool) {
            found.extend(table.replaced(name).into_iter().cloned());
        }
        found.sort_by_key(|process| process.pid);
        found.dedup_by_key(|process| process.pid);
    }
    found
}

/// Every file an update of this installation may replace.
fn roots(proof: &InstallationProof) -> Vec<PathBuf> {
    if proof.canonical_target.is_empty() {
        return Vec::new();
    }
    let target = PathBuf::from(&proof.canonical_target);
    if proof.installer == InstallerKind::UserCommand {
        let launched = launched_target(proof.tool, Path::new(&proof.launcher_path));
        return vec![installed_folder(&launched.unwrap_or(target))];
    }
    let (Some(prefix), Some(package)) = (proof.prefix.as_deref(), proof.package_id.as_deref())
    else {
        return vec![target];
    };
    let prefix = Path::new(prefix);
    match proof.installer {
        InstallerKind::HomebrewFormula => vec![prefix.join("Cellar").join(package)],
        InstallerKind::HomebrewCask => vec![prefix.join("Caskroom").join(package)],
        InstallerKind::Native if proof.update_style == Some(UpdateStyle::SideBySide) => {
            vec![prefix.to_path_buf(), target]
        }
        InstallerKind::Native => crate::vendor::files(proof),
        _ => vec![package_root(proof).unwrap_or(target)],
    }
}

/// The folder a known installer keeps the whole tool in, or else only its program. A typed
/// command does not say what it replaces, but the place of the tool does.
fn installed_folder(target: &Path) -> PathBuf {
    let parts: Vec<_> = target.iter().collect();
    let kept = parts.iter().enumerate().rev().find_map(|(at, part)| {
        let scoped = |name: &std::ffi::OsStr| name.to_string_lossy().starts_with('@');
        match part.to_str()? {
            "Cellar" | "Caskroom" => Some(at + 2),
            "node_modules" => Some(at + 2 + usize::from(scoped(parts.get(at + 1)?))),
            _ => None,
        }
    });
    match kept {
        // The program itself has to be inside that folder.
        Some(kept) if kept < parts.len() => parts.iter().take(kept).collect(),
        _ => target.to_path_buf(),
    }
}

fn names(tool: ToolId) -> &'static [&'static str] {
    match tool {
        ToolId::Codex => &["codex"],
        ToolId::ClaudeCode => &["claude"],
        ToolId::OpenCode => &["opencode"],
        ToolId::Copilot => &["copilot"],
        ToolId::CliProxyApi => &["cliproxyapi", "cli-proxy-api"],
        ToolId::Pi => &["pi"],
        ToolId::Devin => &["devin"],
        // Grok Build's launcher names (see `vendor::discover`), except the generic `agent`, which
        // unrelated programs also use and would leave every usage check unconfirmed.
        ToolId::Cursor => &["cursor-agent", "agent-host", "grok", "gork"],
        ToolId::MuseCode => &["muse"],
        ToolId::GitHubCli => &["gh"],
        ToolId::Poppler => &["pdftotext", "pdftoppm"],
        ToolId::Tesseract => &["tesseract"],
        ToolId::Antigravity => &["agy"],
        ToolId::OhMyPi => &["omp"],
        ToolId::Custom => &[],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_command_may_replace_everything_its_tool_was_installed_with() {
        for (target, folder) in [
            (
                "/opt/homebrew/Cellar/gh/2.0.0/bin/gh",
                "/opt/homebrew/Cellar/gh",
            ),
            (
                "/usr/local/lib/node_modules/@openai/codex/bin/codex.js",
                "/usr/local/lib/node_modules/@openai/codex",
            ),
            ("/h/node_modules/pi/cli.js", "/h/node_modules/pi"),
            ("/h/.local/bin/rg", "/h/.local/bin/rg"),
            ("/h/Cellar/rg", "/h/Cellar/rg"),
        ] {
            assert_eq!(installed_folder(Path::new(target)), Path::new(folder));
        }
    }
}
