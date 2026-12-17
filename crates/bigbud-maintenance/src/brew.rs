//! Only the allowlisted core formula, never an ambiguous or multi-package preview.
pub(crate) mod cask;
pub(crate) mod discovery;
pub(crate) mod health;
mod metadata;
mod runner;

use std::path::{Path, PathBuf};

use crate::brew::discovery::{
    DiscoveryInput, discover_homebrew_formula, revalidate_homebrew_proof,
};
use crate::protocol::{Candidate, InstallationProof, InstallerKind};
use metadata::{Formula, parse_formula};
use runner::{RunFailure, Runner, SystemRunner};

const SOURCE: &str = "homebrew/core";
const CHANNEL: &str = "stable";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum ExecutionFailure {
    Rejected(&'static str),
    Uncertain(&'static str),
}

impl From<&'static str> for ExecutionFailure {
    fn from(reason: &'static str) -> Self {
        Self::Rejected(reason)
    }
}

impl From<RunFailure> for ExecutionFailure {
    fn from(failure: RunFailure) -> Self {
        match failure {
            RunFailure::NotStarted(reason) => Self::Rejected(reason),
            RunFailure::OutcomeUncertain(reason) => Self::Uncertain(reason),
        }
    }
}

/// Resolve a strictly bounded, stable candidate from the original Homebrew install.
pub fn check(proof: &InstallationProof) -> Result<Option<Candidate>, &'static str> {
    check_with(proof, &SystemRunner)
}

/// Upgrade only an exact candidate after a fresh one-formula dry-run, then verify receipts.
pub fn upgrade(
    proof: &InstallationProof,
    candidate: &Candidate,
) -> Result<String, ExecutionFailure> {
    upgrade_with(proof, candidate, &SystemRunner)
}

fn check_with<R: Runner>(
    proof: &InstallationProof,
    runner: &R,
) -> Result<Option<Candidate>, &'static str> {
    let (manager, formula) = validated_formula(proof, runner)?;
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("installed version is missing")?;
    if metadata::compare_versions(&formula.version, installed)? != std::cmp::Ordering::Greater {
        return Ok(None);
    }
    dry_run_exact(runner, &manager, &formula)?;
    Ok(Some(make_candidate(&formula)))
}

fn upgrade_with<R: Runner>(
    proof: &InstallationProof,
    candidate: &Candidate,
    runner: &R,
) -> Result<String, ExecutionFailure> {
    let (manager, formula) = validated_formula(proof, runner)?;
    let expected = make_candidate(&formula);
    if candidate != &expected || candidate.pinned || !candidate.compatible {
        return Err(
            "candidate is stale, pinned, incompatible, or does not match Homebrew metadata".into(),
        );
    }
    let installed = proof
        .observed_version
        .as_deref()
        .ok_or("installed version is missing")?;
    if metadata::compare_versions(&formula.version, installed)? != std::cmp::Ordering::Greater {
        return Err("Homebrew candidate is not newer than the selected installation".into());
    }
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&manager)
        .map_err(|_| "Homebrew manager lock could not be opened")?;
    lock.try_lock()
        .map_err(|_| "another Homebrew operation holds the manager lock")?;
    dry_run_exact(runner, &manager, &formula)?;

    runner.write(&manager, &["upgrade", "--formula", &formula.name])?;

    let fresh =
        discover_homebrew_formula(&proof_input(proof)?).map_err(ExecutionFailure::Uncertain)?;
    if fresh.observed_version.as_deref() != Some(candidate.version.as_str())
        || fresh.package_id != proof.package_id
        || fresh.manager_identity != proof.manager_identity
        || fresh.source.as_deref() != Some(SOURCE)
    {
        return Err(ExecutionFailure::Uncertain(
            "Homebrew upgrade completed but the selected formula could not be verified",
        ));
    }
    Ok(format!("Updated {} to {}", formula.name, candidate.version))
}

fn validated_formula<R: Runner>(
    proof: &InstallationProof,
    runner: &R,
) -> Result<(PathBuf, Formula), &'static str> {
    revalidate_homebrew_proof(proof)?;
    let (name, _) = discovery::formula_for(&proof.tool).ok_or("unqualified formula")?;
    if proof.installer != InstallerKind::HomebrewFormula
        || proof.package_id.as_deref() != Some(name)
        || proof.source.as_deref() != Some(SOURCE)
        || proof.channel.as_deref() != Some(CHANNEL)
        || proof.pinned
        || proof.ownership_proof != "homebrew_formula_receipt_v1"
    {
        return Err("no safely bounded Homebrew upgrade is qualified for this installation");
    }
    let manager = PathBuf::from(
        proof
            .manager_path
            .as_deref()
            .ok_or("Homebrew manager path is missing")?,
    );
    if !manager.is_absolute() {
        return Err("Homebrew manager path must be absolute");
    }
    let prefix = PathBuf::from(
        proof
            .prefix
            .as_deref()
            .ok_or("Homebrew prefix is missing")?,
    );
    let prefix = std::fs::canonicalize(prefix).map_err(|_| "Homebrew prefix is unavailable")?;
    let canonical_manager =
        std::fs::canonicalize(&manager).map_err(|_| "Homebrew manager is unavailable")?;
    let expected_script = prefix.join("Library/Homebrew/brew.sh");
    let expected_link = prefix.join("bin/brew");
    if canonical_manager != expected_script
        && canonical_manager != expected_link
        && canonical_manager != prefix.join("Homebrew/bin/brew")
    {
        return Err("Homebrew manager no longer resolves inside its proven prefix");
    }
    let manager = canonical_manager;
    let result = runner.run(&manager, &["info", "--json=v2", "--formula", name])?;
    let installed_version = proof
        .observed_version
        .as_deref()
        .ok_or("installed version is missing")?;
    let formula = parse_formula(&result.stdout, installed_version)?;
    if formula.name != name || formula.tap != SOURCE || formula.pinned || formula.auto_updates {
        return Err(
            "Homebrew formula identity, pin, or auto-update status is not safely qualified",
        );
    }
    if formula.installed_version.as_deref() != proof.observed_version.as_deref() {
        return Err("Homebrew installed version changed; select the installation again");
    }
    let pins = runner.run(&manager, &["list", "--pinned", "--formula", "--versions"])?;
    if !pins.stdout.is_empty() {
        return Err("Homebrew has pinned formulas; scoped automatic upgrade is disabled");
    }
    Ok((manager, formula))
}

fn dry_run_exact<R: Runner>(
    runner: &R,
    manager: &Path,
    formula: &Formula,
) -> Result<(), &'static str> {
    let preview = runner.run(
        manager,
        &["upgrade", "--dry-run", "--formula", &formula.name],
    )?;
    metadata::require_single_formula_preview(
        &preview.stdout,
        &formula.name,
        &formula.installed_version,
        &formula.version,
    )
}

fn make_candidate(formula: &Formula) -> Candidate {
    Candidate {
        version: formula.version.clone(),
        digest: formula.digest.clone(),
        source: SOURCE.to_owned(),
        channel: CHANNEL.to_owned(),
        compatible: true,
        pinned: false,
        exact_package_id: Some(formula.name.clone()),
    }
}

fn proof_input(proof: &InstallationProof) -> Result<DiscoveryInput, &'static str> {
    Ok(DiscoveryInput {
        installation_id: proof.installation_id.clone(),
        tool: proof.tool.clone(),
        launcher_path: proof.launcher_path.clone().into(),
        manager_path: proof
            .manager_path
            .as_deref()
            .ok_or("Homebrew manager path is missing")?
            .into(),
        prefix: proof
            .prefix
            .as_deref()
            .ok_or("Homebrew prefix is missing")?
            .into(),
        formula: proof
            .package_id
            .clone()
            .ok_or("Homebrew formula identity is missing")?,
        channel: proof.channel.clone().ok_or("Homebrew channel is missing")?,
        pinned: false,
    })
}

#[cfg(test)]
#[cfg(unix)]
#[path = "brew/tests.rs"]
mod tests;

#[cfg(test)]
fn fixture_root() -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    std::env::temp_dir().join(format!(
        "bigbud-brew-fixture-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}
