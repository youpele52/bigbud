use crate::command::Invocation;
use crate::context::Context;
use crate::protocol::{IdentifyInput, InstallationProof, InstallerKind, ReleaseFormat};
use crate::{brew, custom, packages, vendor};
use std::path::Path;

/// Where the server reads release data, and what it will find there.
pub(crate) type Release = (String, ReleaseFormat);

#[derive(Debug)]
pub(crate) struct Found {
    pub proof: InstallationProof,
    pub label: &'static str,
    /// Why this installation cannot be updated whatever its route allows.
    pub reason: Option<&'static str>,
    pub release: Option<Release>,
    pub updates_disabled: bool,
}

/// Names the one installer that owns this launcher. Two matches are never compared: the
/// resolved file decides, and anything unfamiliar stays unknown.
pub(crate) fn find(context: &Context, input: &IdentifyInput) -> Result<Found, &'static str> {
    if let Some(command) = input.user_command.as_deref() {
        return custom::discover(context, input, command);
    }
    let launcher = Path::new(&input.launcher_path);
    if input.installation_id.trim().is_empty() || !launcher.is_absolute() {
        return Err("invalid_path");
    }
    let target = launcher.canonicalize().map_err(|_| "missing")?;
    if !target.is_file() {
        return Err("missing");
    }
    brew::discover_formula(context, input, &target)
        .or_else(|| brew::discover_cask(context, input, &target))
        .or_else(|| packages::discover(context, input, &target))
        .or_else(|| vendor::discover(context, input, &target))
        .ok_or("unknown_installer")?
}

/// Identifies the same launcher again and requires every detail to be unchanged.
pub(crate) fn revalidate(
    context: &Context,
    proof: &InstallationProof,
) -> Result<Found, &'static str> {
    let found = find(context, &again(proof))?;
    if found.proof == *proof {
        Ok(found)
    } else {
        Err("identity_changed")
    }
}

pub(crate) fn again(proof: &InstallationProof) -> IdentifyInput {
    IdentifyInput {
        installation_id: proof.installation_id.clone(),
        tool: proof.tool,
        launcher_path: proof.launcher_path.clone(),
        manager_path: proof.manager_path.clone(),
        user_command: proof.user_command.clone(),
    }
}

pub(crate) fn update_command(
    context: &Context,
    proof: &InstallationProof,
    version: &str,
) -> Option<Invocation> {
    match proof.installer {
        InstallerKind::HomebrewFormula | InstallerKind::HomebrewCask => brew::upgrade(proof),
        InstallerKind::Native => vendor::update(proof, version),
        InstallerKind::UserCommand => custom::update(context, proof),
        _ => packages::install(context, proof, version),
    }
}
