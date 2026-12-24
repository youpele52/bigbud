//! Decides what an installer really did by looking at the installation, not at its exit code.

use super::failure::Failure;
use super::journal::output_name;
use super::output;
use super::slot::Slot;
use crate::custom::{self, LATEST};
use crate::packages::others;
use crate::probe::healthy;
use crate::protocol::{
    Candidate, InstallationProof, InstallerKind, StepKind, StepResult, StepState,
};
use crate::route::{again, find};
use crate::version::compare;
use std::cmp::Ordering;

pub(super) fn run(
    slot: &Slot,
    before: &InstallationProof,
    candidate: &Candidate,
) -> Result<StepResult, Failure> {
    if before.installer == InstallerKind::UserCommand {
        return user_command(slot, before);
    }
    // The first start of a new program can be slow, and finding it again starts it.
    let mut context = slot.context.as_ref().clone();
    context.limits.identify = context.limits.verify;
    let after = find(&context, &again(before))
        .map_err(|reason| match reason {
            "version_unhealthy" => reason,
            _ => "identity_changed",
        })?
        .proof;
    let same = after.installer == before.installer
        && after.package_id == before.package_id
        && after.source == before.source
        && after.channel == before.channel
        && after.manager_path == before.manager_path;
    if !same {
        return Err(Failure::new("identity_changed"));
    }
    if !healthy(&slot.context, &after) {
        return Err(Failure::new("version_unhealthy"));
    }
    let operation = slot.operation()?;
    let listed = operation
        .last(|record| record.is(StepKind::Install))
        .and_then(|record| record.others.as_ref());
    if listed.is_some() && listed != others(&after).as_ref() {
        return Err(Failure::new("other_packages_changed"));
    }
    let version = after.observed_version.clone().ok_or("version_unhealthy")?;
    let newer_than_approved = match compare(&version, &candidate.version) {
        Some(Ordering::Equal) => false,
        Some(Ordering::Greater) => true,
        _ if after.observed_version == before.observed_version => {
            return Err(Failure::new("version_unchanged"));
        }
        _ => return Err(Failure::new("version_changed")),
    };
    slot.journal.access().drop_older_snapshots(&operation);
    Ok(StepResult::Verify {
        version,
        newer_than_approved,
        proof: Box::new(after),
    })
}

/// Nobody knows which version the command should bring. It worked when it ended without an error,
/// or when the tool reports another version than before, and never when the tool stopped working.
fn user_command(slot: &Slot, before: &InstallationProof) -> Result<StepResult, Failure> {
    let mut context = slot.context.as_ref().clone();
    context.limits.identify = context.limits.verify;
    let after = find(&context, &again(before))
        .map_err(|reason| match reason {
            "missing" => "version_unhealthy",
            _ => reason,
        })?
        .proof;
    let (old, new) = (&before.observed_version, &after.observed_version);
    if old.is_some() && new.is_none() {
        return Err(Failure::new("version_unhealthy"));
    }
    if old.is_none() || old == new {
        match exit_code(slot)? {
            Some(0) => {}
            Some(code) => return Err(ended_badly(slot, code)?),
            // Nobody saw the command end, so it neither worked nor failed.
            None => return Err(Failure::new("outcome_unknown")),
        }
    }
    Ok(StepResult::Verify {
        version: new.clone().unwrap_or_else(|| LATEST.to_owned()),
        newer_than_approved: false,
        proof: Box::new(after),
    })
}

/// How the command ended: as its step recorded it or, when the worker stopped before it could, as
/// the shell around it did. None when that shell ended with the worker.
fn exit_code(slot: &Slot) -> Result<Option<i32>, Failure> {
    let operation = slot.operation()?;
    let install = operation.last(|record| record.is(StepKind::Install));
    Ok(match install.map(|record| record.state) {
        Some(StepState::Succeeded) => Some(0),
        Some(StepState::Unknown) => custom::exit_code(&slot.work()),
        _ => Some(1),
    })
}

/// Why a command that ended with an error counts as failed. When the worker stopped before it
/// could report that itself, its output is still there and is added now.
fn ended_badly(slot: &Slot, code: i32) -> Result<Failure, Failure> {
    let operation = slot.operation()?;
    let lost = operation
        .steps
        .iter()
        .rposition(|record| record.is(StepKind::Install) && record.state == StepState::Unknown);
    Ok(match lost {
        None => Failure::new("version_unchanged"),
        Some(index) => output::explain(
            &slot.context,
            &slot.folder().join(output_name(index)),
            "version_unchanged",
            Some(code),
            slot.typed_command()?.as_deref(),
        ),
    })
}
