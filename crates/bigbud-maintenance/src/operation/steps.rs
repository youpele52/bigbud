use super::failure::Failure;
use super::slot::Slot;
use super::{install, launch, restore, snapshot, verify};
use crate::evidence::digest_of;
use crate::protocol::{
    Change, ChangeKind, InstallationProof, InstallerKind, KeptCopy, RestartStatus, StepInput,
    StepKind, StepResult,
};
use crate::route::{again, blocked, find, revalidate};
use crate::service::{Restart, plan, running_services};
use crate::{brew, vendor};
use std::thread;
use std::time::{Duration, Instant};

pub(super) fn run(slot: &Slot, step: &StepInput) -> Result<StepResult, Failure> {
    match step.kind {
        StepKind::Refresh => refresh(slot, step),
        StepKind::Preview => preview(slot, step),
        StepKind::Snapshot => {
            revalidate(&slot.context, &step.installation)?;
            snapshot::take(slot, &step.installation).map(|kept| StepResult::Snapshot { kept })
        }
        StepKind::Install => install::run(slot, step),
        StepKind::Verify => verify::run(slot, &step.installation, &step.candidate),
        StepKind::RestartService => restart(slot, step),
        StepKind::Restore => restore::run(slot, &step.installation),
    }
}

fn updatable(slot: &Slot, step: &StepInput) -> Result<(), Failure> {
    let found = revalidate(&slot.context, &step.installation)?;
    match blocked(&slot.context, &found) {
        Some(reason) => Err(Failure::new(reason)),
        None if found.updates_disabled => Err(Failure::new("updates_disabled")),
        None => Ok(()),
    }
}

/// Only Homebrew keeps a local package list that can be older than the offer.
fn refresh(slot: &Slot, step: &StepInput) -> Result<StepResult, Failure> {
    updatable(slot, step)?;
    let proof = &step.installation;
    if matches!(
        proof.installer,
        InstallerKind::HomebrewFormula | InstallerKind::HomebrewCask
    ) {
        let command = brew::refresh(proof).ok_or("installer_unavailable")?;
        launch::run(slot, &command, proof.manager_path.as_deref())?;
    }
    Ok(StepResult::Finished {})
}

fn preview(slot: &Slot, step: &StepInput) -> Result<StepResult, Failure> {
    updatable(slot, step)?;
    let (context, proof, candidate) = (&slot.context, &step.installation, &step.candidate);
    if proof.pinned || candidate.pinned {
        return Err(Failure::new("pinned"));
    }
    let changes = match proof.installer {
        InstallerKind::HomebrewFormula | InstallerKind::HomebrewCask => {
            brew::preview(context, proof, candidate)?
        }
        _ => {
            // oh-my-pi reports its own offer, so it can be asked again right here.
            if proof.tool == crate::protocol::ToolId::OhMyPi
                && vendor::offer(context, proof, None)?.as_ref() != Some(candidate)
            {
                return Err(Failure::new("version_changed"));
            }
            vec![Change {
                name: name(proof).ok_or("identity_changed")?,
                from: proof.observed_version.clone(),
                to: candidate.version.clone(),
                kind: ChangeKind::Requested,
            }]
        }
    };
    let services = running_services(context, proof);
    let digest = digest_of(&(
        &changes,
        &services,
        &candidate.version,
        &candidate.digest,
        &proof.evidence_digest,
    ))?;
    Ok(StepResult::Preview {
        changes,
        services_shared: !services.is_empty(),
        services,
        digest,
        keeps_old_copy: snapshot::kept(proof) != KeptCopy::None,
    })
}

/// A user's own command names no package, so its tool stands in for one.
fn name(proof: &InstallationProof) -> Option<String> {
    let own = proof.installer == InstallerKind::UserCommand;
    proof
        .package_id
        .clone()
        .or_else(|| own.then(|| proof.installation_id.clone()))
}

fn restart(slot: &Slot, step: &StepInput) -> Result<StepResult, Failure> {
    let context = &slot.context;
    // The installation as it is now, so that "current" means the version just installed.
    let proof = find(context, &again(&step.installation))?.proof;
    let installed_at = slot
        .operation()?
        .last(|record| record.is(StepKind::Install))
        .and_then(|record| record.finished_at_ms)
        .map(|end| end / 1000);
    let (command, confirm) = match plan(context, &proof, installed_at)? {
        Restart::Settled(status, version) => return Ok(StepResult::Restart { status, version }),
        Restart::Run(run) => *run,
    };
    launch::run(slot, &command, command.program.to_str())?;
    let deadline = Instant::now() + context.limits.service;
    loop {
        if let Some(version) = confirm.check(context) {
            return Ok(StepResult::Restart {
                status: RestartStatus::Restarted,
                version: Some(version),
            });
        }
        if Instant::now() >= deadline {
            return Err(Failure::new("service_restart"));
        }
        thread::sleep(Duration::from_millis(250));
    }
}
