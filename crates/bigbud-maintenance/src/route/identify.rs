use super::find::{Found, find, update_command};
use super::table::route;
use crate::context::Context;
use crate::custom;
use crate::protocol::{Identified, IdentifyInput, InstallerKind, ToolId};
use std::path::Path;

/// Stands in for the version in a command that names one.
const ANY_VERSION: &str = "<version>";

/// Why bigbud may not run this installer now. None means it may.
pub(crate) fn blocked(context: &Context, found: &Found) -> Option<&'static str> {
    if cfg!(windows) {
        // Closing the desktop app there would still end a running installer.
        return Some("windows_manual");
    }
    if let Some(reason) = found.reason {
        return Some(reason);
    }
    let proof = &found.proof;
    if proof.installer == InstallerKind::UserCommand {
        // The user chose it. A test run may still start nothing but the route it tests.
        return context.qualify.is_some().then_some("not_yet_proven");
    }
    match route(proof.tool, proof.installer) {
        None => Some("unsupported_platform"),
        Some(route) if route.update => None,
        Some(_) if context.qualifies(proof.tool, Path::new(&proof.canonical_target)) => None,
        Some(_) => Some("not_yet_proven"),
    }
}

pub(crate) fn identify(context: &Context, input: &IdentifyInput) -> Identified {
    let found = match find(context, input) {
        Ok(found) => found,
        Err(reason) => {
            return Identified {
                proof: None,
                reason_code: Some(reason.to_owned()),
                update_enabled: false,
                auto_install_enabled: false,
                installer_label: "Unknown installer".to_owned(),
                command: Vec::new(),
                release_url: None,
                release_format: None,
            };
        }
    };
    let reason = blocked(context, &found);
    let own = found.proof.installer == InstallerKind::UserCommand;
    let mut command = if own {
        custom::shown(context, &found.proof)
    } else {
        update_command(context, &found.proof, ANY_VERSION)
            .map(|command| command.argv())
            .unwrap_or_default()
    };
    if found.proof.tool == ToolId::MuseCode && found.proof.installer == InstallerKind::Native {
        // Without this the same command would open Muse instead of updating it.
        command.splice(
            0..0,
            ["env".to_owned(), "MUSE_LAUNCHER_INSTALL=1".to_owned()],
        );
    }
    let (release_url, release_format) = found.release.clone().unzip();
    Identified {
        update_enabled: reason.is_none(),
        auto_install_enabled: reason.is_none()
            && (own
                || route(found.proof.tool, found.proof.installer)
                    .is_some_and(|route| route.auto_install)),
        reason_code: reason.map(str::to_owned),
        installer_label: found.label.to_owned(),
        command,
        release_url,
        release_format,
        proof: Some(found.proof),
    }
}
