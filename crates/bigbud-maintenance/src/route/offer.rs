use super::find::{Found, revalidate};
use crate::context::Context;
use crate::protocol::{Candidate, InstallationProof, InstallerKind, OfferStatus, Offered, ToolId};
use crate::{brew, custom, packages, vendor, version};

const MAX_METADATA: usize = 256 * 1024;

/// Validates what the server fetched, for exactly this installation.
pub(crate) fn offer(
    context: &Context,
    proof: &InstallationProof,
    metadata: Option<&str>,
) -> Offered {
    let answer = |status, candidate, reason: Option<&str>| Offered {
        status,
        candidate,
        reason_code: reason.map(str::to_owned),
    };
    let found = match revalidate(context, proof) {
        Ok(found) => found,
        Err(reason) => return answer(OfferStatus::Unsupported, None, Some(reason)),
    };
    if found.updates_disabled {
        return answer(OfferStatus::UpdatesDisabled, None, Some("updates_disabled"));
    }
    match candidate(context, &found, metadata) {
        Ok(Some(candidate)) if proof.pinned => {
            answer(OfferStatus::Pinned, Some(candidate), Some("pinned"))
        }
        Ok(Some(candidate)) => answer(OfferStatus::Available, Some(candidate), None),
        Ok(None) => answer(OfferStatus::Current, None, None),
        Err("pinned") => answer(OfferStatus::Pinned, None, Some("pinned")),
        Err(reason) => answer(OfferStatus::Unsupported, None, Some(reason)),
    }
}

fn candidate(
    context: &Context,
    found: &Found,
    metadata: Option<&str>,
) -> Result<Option<Candidate>, &'static str> {
    if metadata.is_some_and(|metadata| metadata.len() > MAX_METADATA) {
        return Err("release_malformed");
    }
    let proof = &found.proof;
    if proof.installer == InstallerKind::UserCommand {
        return custom::offer(proof).map(Some);
    }
    if found.release.is_none() && proof.tool != ToolId::OhMyPi {
        return Err(found.reason.unwrap_or("no_version_source"));
    }
    match proof.installer {
        InstallerKind::HomebrewFormula | InstallerKind::HomebrewCask => {
            brew::offer(proof, metadata.ok_or("release_missing")?)
        }
        InstallerKind::Native | InstallerKind::Unsupported => {
            vendor::offer(context, proof, metadata)
        }
        InstallerKind::GlobalNpm
        | InstallerKind::GlobalPnpm
        | InstallerKind::GlobalBun
        | InstallerKind::GlobalYarn => package(proof, metadata.ok_or("release_missing")?),
        InstallerKind::Winget
        | InstallerKind::Scoop
        | InstallerKind::Chocolatey
        | InstallerKind::UserCommand => Err("windows_manual"),
    }
}

fn package(proof: &InstallationProof, metadata: &str) -> Result<Option<Candidate>, &'static str> {
    let name = proof.package_id.clone().ok_or("identity_changed")?;
    let (version, digest) = packages::latest(&name, metadata)?;
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("version_unhealthy")?;
    if !version::compare(&version, installed).is_some_and(|order| order.is_gt()) {
        return Ok(None);
    }
    if name == "@opencode/cli" && !version.starts_with("2.") {
        return Err("incompatible_version");
    }
    Ok(Some(Candidate {
        version,
        digest,
        source: proof.source.clone().ok_or("identity_changed")?,
        channel: proof.channel.clone().ok_or("identity_changed")?,
        compatible: true,
        pinned: false,
        exact_package_id: Some(name),
    }))
}
