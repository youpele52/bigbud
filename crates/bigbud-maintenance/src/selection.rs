use std::fs;
use std::path::{Path, PathBuf};

use crate::protocol::{Candidate, InstallationProof, InstallerKind};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CandidateDecision {
    Eligible,
    Rejected(&'static str),
}

pub fn probe_selected_installation(proof: &InstallationProof) -> Result<PathBuf, &'static str> {
    validate_proof_shape(proof)?;
    if matches!(&proof.installer, InstallerKind::Unsupported) {
        return Err("selected installation method is unsupported");
    }

    let launcher = Path::new(&proof.launcher_path);
    let target = Path::new(&proof.canonical_target);
    if !launcher.is_absolute() || !target.is_absolute() {
        return Err("selected installation paths must be absolute");
    }
    let observed_target =
        fs::canonicalize(launcher).map_err(|_| "selected launcher cannot be resolved")?;
    let expected_target =
        fs::canonicalize(target).map_err(|_| "canonical target cannot be resolved")?;
    if observed_target != expected_target {
        return Err("selected launcher changed target; fresh proof is required");
    }
    let metadata =
        fs::metadata(&observed_target).map_err(|_| "selected executable is unavailable")?;
    if !metadata.is_file() {
        return Err("selected target is not a regular file");
    }
    Ok(observed_target)
}

pub fn validate_candidate(proof: &InstallationProof, candidate: &Candidate) -> CandidateDecision {
    if validate_proof_shape(proof).is_err() {
        return CandidateDecision::Rejected("installation proof is incomplete");
    }
    if !candidate.compatible {
        return CandidateDecision::Rejected("candidate is incompatible");
    }
    if candidate.pinned || proof.pinned {
        return CandidateDecision::Rejected("installation or candidate is pinned");
    }
    if candidate.version.trim().is_empty()
        || candidate.digest.trim().is_empty()
        || candidate.source.trim().is_empty()
        || candidate.channel.trim().is_empty()
    {
        return CandidateDecision::Rejected("candidate identity is incomplete");
    }
    if proof.source.as_deref() != Some(candidate.source.as_str()) {
        return CandidateDecision::Rejected("candidate source differs from selected installer");
    }
    if proof.channel.as_deref() != Some(candidate.channel.as_str()) {
        return CandidateDecision::Rejected("candidate channel differs from installation");
    }
    if proof.package_id.as_deref() != candidate.exact_package_id.as_deref() {
        return CandidateDecision::Rejected("candidate package identity differs from installation");
    }
    if !adapter_qualified(proof) {
        return CandidateDecision::Rejected(
            "no qualified safe update adapter for this installation",
        );
    }
    CandidateDecision::Eligible
}

pub(crate) fn adapter_qualified(proof: &InstallationProof) -> bool {
    match &proof.installer {
        InstallerKind::HomebrewFormula => {
            crate::brew::discovery::formula_for(&proof.tool)
                .is_some_and(|(name, _)| proof.package_id.as_deref() == Some(name))
                && proof.source.as_deref() == Some("homebrew/core")
                && proof.ownership_proof == "homebrew_formula_receipt_v1"
                && matches!(
                    proof.prefix.as_deref(),
                    Some("/opt/homebrew" | "/usr/local" | "/home/linuxbrew/.linuxbrew")
                )
        }
        InstallerKind::HomebrewCask => crate::brew::cask::is_execution_qualified(proof),
        _ => false,
    }
}

fn validate_proof_shape(proof: &InstallationProof) -> Result<(), &'static str> {
    if proof.installation_id.trim().is_empty()
        || proof.ownership_proof.trim().is_empty()
        || proof.evidence_digest.trim().is_empty()
    {
        return Err("installation proof is incomplete");
    }
    if proof.launcher_path.trim().is_empty() || proof.canonical_target.trim().is_empty() {
        return Err("installation paths are required");
    }
    match &proof.installer {
        InstallerKind::HomebrewFormula | InstallerKind::HomebrewCask => {
            require(
                proof.manager_path.as_deref(),
                "Homebrew executable proof is required",
            )?;
            require(
                proof.manager_identity.as_deref(),
                "Homebrew identity proof is required",
            )?;
            require(
                proof.package_id.as_deref(),
                "Homebrew package identity is required",
            )?;
            require(proof.source.as_deref(), "Homebrew source proof is required")?;
            require(proof.prefix.as_deref(), "Homebrew prefix proof is required")?;
        }
        InstallerKind::GlobalNpm | InstallerKind::GlobalPnpm | InstallerKind::GlobalBun => {
            require(
                proof.manager_path.as_deref(),
                "global package manager proof is required",
            )?;
            require(
                proof.manager_identity.as_deref(),
                "runtime identity proof is required",
            )?;
            require(
                proof.package_id.as_deref(),
                "global package identity is required",
            )?;
            require(
                proof.prefix.as_deref(),
                "global package root proof is required",
            )?;
        }
        InstallerKind::Winget | InstallerKind::Scoop | InstallerKind::Chocolatey => {
            require(
                proof.manager_path.as_deref(),
                "package manager executable proof is required",
            )?;
            require(
                proof.manager_identity.as_deref(),
                "package manager identity proof is required",
            )?;
            require(
                proof.package_id.as_deref(),
                "exact package identity is required",
            )?;
            require(
                proof.scope.as_deref(),
                "package installation scope is required",
            )?;
            require(proof.source.as_deref(), "package source proof is required")?;
        }
        InstallerKind::Native => return Err("native update method is not qualified"),
        InstallerKind::Unsupported => return Err("selected installation method is unsupported"),
    }
    Ok(())
}

fn require(value: Option<&str>, message: &'static str) -> Result<(), &'static str> {
    if value.is_some_and(|text| !text.trim().is_empty()) {
        Ok(())
    } else {
        Err(message)
    }
}

#[cfg(test)]
#[path = "selection.tests.rs"]
mod tests;
