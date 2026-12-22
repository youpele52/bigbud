//! The last checks before an installer starts, and the start itself.

use super::failure::Failure;
use super::launch;
use super::slot::Slot;
use crate::packages::others;
use crate::protocol::{StepInput, StepKind, StepResult};
use crate::route::{blocked, revalidate, update_command};

pub(super) fn run(slot: &Slot, step: &StepInput) -> Result<StepResult, Failure> {
    let (proof, candidate) = (&step.installation, &step.candidate);
    let allowed = step.grant.as_ref().is_some_and(|grant| {
        grant.authorized
            && grant.installation_id == proof.installation_id
            && grant.candidate_digest == candidate.digest
            && grant.grant_generation != 0
    });
    if !allowed {
        return Err(Failure::new("not_authorized"));
    }
    let operation = slot.operation()?;
    let preview = operation
        .last(|record| record.succeeded(StepKind::Preview))
        .ok_or("not_previewed")?;
    let shown = preview
        .result
        .as_ref()
        .and_then(|result| result.get("digest")?.as_str());
    if shown.is_none() || shown != step.approved_digest.as_deref() {
        return Err(Failure::new("approval_changed"));
    }
    if preview.input.installation != *proof || preview.input.candidate != *candidate {
        return Err(Failure::new("approval_changed"));
    }
    let found = revalidate(&slot.context, proof)?;
    if let Some(reason) = blocked(&slot.context, &found) {
        return Err(Failure::new(reason));
    }
    if found.updates_disabled {
        return Err(Failure::new("updates_disabled"));
    }
    if proof.pinned || candidate.pinned || !candidate.compatible {
        return Err(Failure::new("pinned"));
    }
    let command =
        update_command(&slot.context, proof, &candidate.version).ok_or("installer_unavailable")?;
    let listed = others(proof);
    slot.update(|record| record.others = listed)?;
    launch::run(slot, &command, proof.manager_path.as_deref())?;
    Ok(StepResult::Finished {})
}
