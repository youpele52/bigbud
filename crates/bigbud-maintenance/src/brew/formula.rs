use super::manager::owner;
use crate::context::Context;
use crate::evidence::{digest, digest_of, is_component, read_record, writable};
use crate::protocol::{
    IdentifyInput, InstallationProof, InstallerKind, ReleaseFormat, ToolId, UpdateStyle,
};
use crate::route::Found;
use crate::version;
use std::path::Path;

pub(super) const TAP: &str = "homebrew/core";

/// The formula and the program it installs for this tool.
fn formula_for(tool: ToolId) -> Option<(&'static str, &'static str)> {
    match tool {
        ToolId::GitHubCli => Some(("gh", "gh")),
        ToolId::Tesseract => Some(("tesseract", "tesseract")),
        ToolId::Poppler => Some(("poppler", "pdftotext")),
        ToolId::CliProxyApi => Some(("cliproxyapi", "cliproxyapi")),
        _ => None,
    }
}

/// Homebrew names a folder `4.1.1_2` while its receipt may only say `4.1.1`.
fn folder_matches(folder: &str, recorded: &str) -> bool {
    folder == recorded
        || folder
            .strip_prefix(recorded)
            .and_then(|rest| rest.strip_prefix('_'))
            .is_some_and(|revision| {
                !revision.is_empty() && revision.bytes().all(|byte| byte.is_ascii_digit())
            })
}

/// None when the launcher does not come from this tool's formula.
pub(crate) fn discover(
    context: &Context,
    input: &IdentifyInput,
    target: &Path,
) -> Option<Result<Found, &'static str>> {
    let (name, command) = formula_for(input.tool)?;
    let prefix = context
        .prefixes
        .iter()
        .filter_map(|prefix| prefix.canonicalize().ok())
        .find(|prefix| target.starts_with(prefix.join("Cellar").join(name)))?;
    Some(prove(input, target, &prefix, name, command))
}

fn prove(
    input: &IdentifyInput,
    target: &Path,
    prefix: &Path,
    name: &str,
    command: &str,
) -> Result<Found, &'static str> {
    let cellar = prefix.join("Cellar").join(name);
    let folder = target
        .strip_prefix(&cellar)
        .ok()
        .and_then(|path| path.components().next())
        .and_then(|part| part.as_os_str().to_str())
        .filter(|folder| is_component(folder))
        .ok_or("identity_changed")?;
    let keg = cellar.join(folder);
    if target != keg.join("bin").join(command) {
        return Err("unknown_installer");
    }
    let receipt = read_record(&keg.join("INSTALL_RECEIPT.json")).ok_or("source_unverified")?;
    let record: serde_json::Value =
        serde_json::from_slice(&receipt).map_err(|_| "source_unverified")?;
    let text = |pointer: &str| record.pointer(pointer).and_then(serde_json::Value::as_str);
    let recorded = text("/version")
        .or_else(|| text("/source/versions/stable"))
        .ok_or("source_unverified")?;
    if !folder_matches(folder, recorded) || !version::is_stable(folder) {
        return Err("source_unverified");
    }
    let tap = text("/tap").or_else(|| text("/source/tap"));
    if tap != Some(TAP) {
        return Err("custom_source");
    }
    let (manager, identity) = owner(prefix).ok_or("unknown_installer")?;
    let evidence_digest = digest_of(&(&manager, &identity, target, digest(&receipt), folder))?;
    let proof = InstallationProof {
        installation_id: input.installation_id.clone(),
        tool: input.tool,
        installer: InstallerKind::HomebrewFormula,
        launcher_path: input.launcher_path.clone(),
        canonical_target: target.to_string_lossy().into_owned(),
        observed_version: Some(folder.to_owned()),
        package_id: Some(name.to_owned()),
        manager_path: Some(manager.to_string_lossy().into_owned()),
        manager_identity: Some(identity),
        source: Some(TAP.to_owned()),
        scope: Some("user_prefix".to_owned()),
        prefix: Some(prefix.to_string_lossy().into_owned()),
        channel: Some("stable".to_owned()),
        pinned: is_pinned(prefix, name),
        ownership_proof: "homebrew_formula_receipt_v1".to_owned(),
        evidence_digest,
        update_style: Some(UpdateStyle::InPlace),
        user_command: None,
    };
    Ok(Found {
        reason: (!writable(&cellar)).then_some("admin_required"),
        label: "Homebrew",
        release: Some((
            format!("https://formulae.brew.sh/api/formula/{name}.json"),
            ReleaseFormat::Json,
        )),
        updates_disabled: false,
        proof,
    })
}

/// Homebrew keeps one link per pinned formula.
pub(super) fn is_pinned(prefix: &Path, name: &str) -> bool {
    is_component(name)
        && prefix
            .join("var/homebrew/pinned")
            .join(name)
            .symlink_metadata()
            .is_ok()
}

#[cfg(test)]
mod tests {
    use super::folder_matches;

    #[test]
    fn a_folder_revision_belongs_to_the_recorded_version() {
        assert!(folder_matches("4.1.1_2", "4.1.1"));
        assert!(folder_matches("25.08.0", "25.08.0"));
        assert!(!folder_matches("4.1.10", "4.1.1"));
        assert!(!folder_matches("4.1.1_", "4.1.1"));
        assert!(!folder_matches("4.1.1_x", "4.1.1"));
    }
}
