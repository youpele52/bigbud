use super::{cask, formula};
use crate::protocol::{Candidate, InstallationProof, InstallerKind};
use crate::version;
use serde_json::Value;

/// Reads the public feed. A check never runs Homebrew, so it can never change it.
pub(crate) fn offer(
    proof: &InstallationProof,
    metadata: &str,
) -> Result<Option<Candidate>, &'static str> {
    let item: Value = serde_json::from_str(metadata).map_err(|_| "release_malformed")?;
    let package = proof.package_id.as_deref().ok_or("identity_changed")?;
    let text = |pointer: &str| item.pointer(pointer).and_then(Value::as_str);
    let (name, tap, version, checksum) = match proof.installer {
        InstallerKind::HomebrewFormula => {
            let stable = text("/versions/stable").ok_or("release_malformed")?;
            let version = match item.get("revision").and_then(Value::as_u64) {
                Some(revision) if revision > 0 => format!("{stable}_{revision}"),
                _ => stable.to_owned(),
            };
            (
                text("/name"),
                formula::TAP,
                version,
                text("/urls/stable/checksum"),
            )
        }
        InstallerKind::HomebrewCask => (
            text("/token"),
            cask::TAP,
            text("/version").ok_or("release_malformed")?.to_owned(),
            text("/sha256"),
        ),
        _ => return Err("identity_changed"),
    };
    if name != Some(package) || text("/tap") != Some(tap) {
        return Err("release_unverified");
    }
    if item.get("disabled").and_then(Value::as_bool) == Some(true) {
        return Err("release_disabled");
    }
    let checksum = checksum
        .filter(|sum| sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or("release_unverified")?;
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("version_unhealthy")?;
    if !version::compare(&version, installed)
        .ok_or("release_malformed")?
        .is_gt()
    {
        return Ok(None);
    }
    Ok(Some(Candidate {
        version,
        digest: checksum.to_owned(),
        source: tap.to_owned(),
        channel: proof.channel.clone().ok_or("identity_changed")?,
        compatible: true,
        pinned: proof.pinned,
        exact_package_id: proof.package_id.clone(),
    }))
}
