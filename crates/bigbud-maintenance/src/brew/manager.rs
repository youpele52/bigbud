use crate::command::Invocation;
use crate::protocol::{InstallationProof, InstallerKind};
use std::path::{Path, PathBuf};

/// Keep the old version folder, never prompt, and never change anything on a read.
/// `HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK` stays unset: it hides packages the upgrade changes.
const QUIET: [(&str, &str); 5] = [
    ("HOMEBREW_NO_INSTALL_CLEANUP", "1"),
    ("HOMEBREW_NO_ANALYTICS", "1"),
    ("HOMEBREW_NO_ASK", "1"),
    ("HOMEBREW_NO_ENV_HINTS", "1"),
    ("HOMEBREW_NO_COLOR", "1"),
];

/// The Homebrew of one prefix. Its launcher must resolve inside that same prefix.
pub(super) fn owner(prefix: &Path) -> Option<(PathBuf, String)> {
    let launcher = prefix.join("bin/brew");
    let script = launcher.canonicalize().ok()?;
    // The path and not the contents: `brew update` replaces the script itself.
    (script.is_file() && script.starts_with(prefix))
        .then(|| (launcher, format!("homebrew:{}", script.display())))
}

pub(crate) fn brew(proof: &InstallationProof, args: &[&str]) -> Option<Invocation> {
    let manager = proof.manager_path.as_deref()?;
    Some(
        Invocation::new(manager, args)
            .env(&QUIET)
            .env(&[("HOMEBREW_NO_AUTO_UPDATE", "1")]),
    )
}

/// Only updates Homebrew's own package list.
pub(crate) fn refresh(proof: &InstallationProof) -> Option<Invocation> {
    Some(Invocation::new(proof.manager_path.as_deref()?, &["update"]).env(&QUIET))
}

pub(super) fn kind(proof: &InstallationProof) -> Option<&'static str> {
    match proof.installer {
        InstallerKind::HomebrewFormula => Some("--formula"),
        InstallerKind::HomebrewCask => Some("--cask"),
        _ => None,
    }
}

pub(crate) fn upgrade(proof: &InstallationProof) -> Option<Invocation> {
    brew(
        proof,
        &["upgrade", kind(proof)?, proof.package_id.as_deref()?],
    )
}
