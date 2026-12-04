//! E4c patch saves over Direct SSH: the part, compose and commit steps of the target's lane.

use std::time::Instant;

use super::super::workspace_patch_plan::{lock_name, plan_copies};
use super::{
    PatchLane, STATE_COMMITTED, STATE_COMPOSED, STATE_COMPOSING, STATE_UPLOADING, refused, state,
};
use crate::transport::{
    Transport,
    workspace::patch_recipe::{self as recipe, Answer, PART_BYTES, Refused, Step},
};
use crate::v1::{
    ErrorCode, WorkspacePatchRefusal as Refusal, WorkspacePatchRequest, WorkspacePatchState,
};

const MAX_FRAME_DATA: usize = 48 * 1024;

impl PatchLane {
    pub(super) fn part(
        &mut self,
        transport: &Transport,
        id: &str,
        request: &WorkspacePatchRequest,
        now: Instant,
    ) -> Result<WorkspacePatchState, ErrorCode> {
        let data = &request.data;
        if data.is_empty() || data.len() > MAX_FRAME_DATA {
            return Err(ErrorCode::InvalidOperands);
        }
        let Some(upload) = self.uploads.get_mut(id) else {
            return Ok(state(id, None, Refusal::UploadUnknown));
        };
        upload.last_used = now;
        if upload.state != STATE_UPLOADING {
            return Err(ErrorCode::InvalidOperands);
        }
        let held = upload.received + upload.pending.len() as u64;
        let offset = request.offset;
        if offset > held {
            return Ok(refused(id, Some(upload), &Refused::OutOfOrder(held)));
        }
        if offset + data.len() as u64 > upload.inserted_total {
            return Err(ErrorCode::InvalidOperands);
        }
        if offset < upload.received {
            // The host truncates to this offset on the next flush.
            upload.received = offset;
            upload.pending.clear();
        } else {
            upload.pending.truncate((offset - upload.received) as usize);
        }
        upload.pending.extend_from_slice(data);
        let complete = upload.received + upload.pending.len() as u64 == upload.inserted_total;
        if upload.pending.len() >= PART_BYTES || complete {
            let pending = std::mem::take(&mut upload.pending);
            let step = Step::Part {
                held: upload.received,
                data: &pending,
            };
            match recipe::run(transport, &upload.root, &upload.path, id, &step)? {
                Answer::Ok(held) if held == upload.received + pending.len() as u64 => {
                    upload.received = held;
                }
                Answer::Refused(Refused::OutOfOrder(held)) => {
                    upload.received = held.min(upload.received);
                    return Ok(refused(
                        id,
                        Some(upload),
                        &Refused::OutOfOrder(upload.received),
                    ));
                }
                Answer::Refused(Refused::UploadUnknown) => return Ok(self.forget(id)),
                Answer::Refused(refusal) => return Ok(refused(id, Some(upload), &refusal)),
                Answer::Ok(_) | Answer::Saved(_) => return Err(ErrorCode::WorkspaceWriteFailed),
            }
        }
        Ok(state(id, Some(upload), Refusal::None))
    }

    pub(super) fn compose(
        &mut self,
        transport: &Transport,
        id: &str,
        now: Instant,
    ) -> Result<WorkspacePatchState, ErrorCode> {
        let Some(upload) = self.uploads.get_mut(id) else {
            return Ok(state(id, None, Refusal::UploadUnknown));
        };
        upload.last_used = now;
        if matches!(upload.state, STATE_COMPOSED | STATE_COMMITTED) {
            return Ok(state(id, Some(upload), Refusal::None));
        }
        let held = upload.received + upload.pending.len() as u64;
        if held != upload.inserted_total || !upload.pending.is_empty() {
            return Ok(refused(
                id,
                Some(upload),
                &Refused::OutOfOrder(upload.received),
            ));
        }
        upload.state = STATE_COMPOSING;
        let answer = if upload.composed < upload.binding.result_size || !upload.stage_started {
            let (copies, cursor, length) = plan_copies(&upload.binding, upload.cursor);
            let step = Step::Compose {
                staged: upload.composed,
                copies: &copies,
            };
            match recipe::run(transport, &upload.root, &upload.path, id, &step)? {
                Answer::Ok(staged) if staged == upload.composed + length => {
                    upload.composed = staged;
                    upload.cursor = cursor;
                    upload.stage_started = true;
                    return Ok(state(id, Some(upload), Refusal::None));
                }
                // The stage didn't grow as planned: the base changed size, or something else
                // wrote to the stage. Only the base's hash may call it a conflict (finding 11):
                // the seal step compares it; anything else rebuilds the stage.
                Answer::Ok(_) => {
                    let verify = Step::Seal {
                        result_size: upload.binding.result_size,
                        result_sha256: &upload.binding.result_sha256,
                        base_sha256: &upload.binding.base_sha256,
                    };
                    match recipe::run(transport, &upload.root, &upload.path, id, &verify)? {
                        conflict @ Answer::Refused(Refused::Conflict(_)) => conflict,
                        _ => Answer::Refused(Refused::Restart(0)),
                    }
                }
                other => other,
            }
        } else {
            let step = Step::Seal {
                result_size: upload.binding.result_size,
                result_sha256: &upload.binding.result_sha256,
                base_sha256: &upload.binding.base_sha256,
            };
            match recipe::run(transport, &upload.root, &upload.path, id, &step)? {
                Answer::Ok(_) => {
                    upload.state = STATE_COMPOSED;
                    return Ok(state(id, Some(upload), Refusal::None));
                }
                other => other,
            }
        };
        let Answer::Refused(refusal) = answer else {
            return Err(ErrorCode::WorkspaceWriteFailed);
        };
        match refusal {
            Refused::UploadUnknown => Ok(self.forget(id)),
            // An earlier step is still running on the host: the client retries shortly.
            Refused::Staging => Err(ErrorCode::WorkspaceReadTimedOut),
            Refused::Restart(_) => {
                upload.composed = 0;
                upload.cursor = (0, 0);
                upload.stage_started = false;
                Ok(state(id, Some(upload), Refusal::None))
            }
            Refused::Conflict(_) | Refused::Mismatch => {
                let reply = refused(id, None, &refusal);
                self.drop_upload(transport, id);
                Ok(reply)
            }
            refusal => Ok(refused(id, Some(upload), &refusal)),
        }
    }

    pub(super) fn commit(
        &mut self,
        transport: &Transport,
        id: &str,
        now: Instant,
    ) -> Result<WorkspacePatchState, ErrorCode> {
        let Some(upload) = self.uploads.get_mut(id) else {
            return Ok(state(id, None, Refusal::UploadUnknown));
        };
        upload.last_used = now;
        match upload.state {
            STATE_COMMITTED => return Ok(state(id, Some(upload), Refusal::None)),
            STATE_COMPOSED => {}
            _ => return Err(ErrorCode::InvalidOperands),
        }
        let lock = lock_name(&upload.path);
        let step = Step::Commit {
            base_sha256: &upload.binding.base_sha256,
            result_sha256: &upload.binding.result_sha256,
            result_size: upload.binding.result_size,
            lock: &lock,
        };
        let answer =
            match recipe::run_detailed(transport, &upload.root, &upload.path, id, &step, None) {
                Ok(answer) => answer,
                // Never launched (the policy or pinned command was refused, no owner process, or
                // the master refused the session): nothing happened, and the commit may be asked
                // again (second review, finding 9).
                Err(failure) if !failure.launched => {
                    return Err(match failure.code {
                        ErrorCode::OwnerUnavailable => ErrorCode::OwnerUnavailable,
                        _ => ErrorCode::TargetConnecting,
                    });
                }
                // Launched and lost: the rename may have happened. Never commit again; read back.
                Err(_) => {
                    self.uploads.remove(id);
                    return Ok(state(id, None, Refusal::OutcomeUnknown));
                }
            };
        match answer {
            Answer::Saved(hash) if hash == upload.binding.result_sha256 => {
                upload.state = STATE_COMMITTED;
                Ok(state(id, Some(upload), Refusal::None))
            }
            Answer::Saved(_) | Answer::Ok(_) => {
                self.uploads.remove(id);
                Ok(state(id, None, Refusal::OutcomeUnknown))
            }
            Answer::Refused(Refused::Io) => Err(ErrorCode::WorkspaceWriteFailed),
            // Before the rename: nothing was published, and the commit may be asked again.
            Answer::Refused(Refused::Staging) => Err(ErrorCode::WorkspaceReadTimedOut),
            // The stage vanished: the client settles the outcome by reading back.
            Answer::Refused(Refused::UploadUnknown) => {
                self.uploads.remove(id);
                Ok(state(id, None, Refusal::OutcomeUnknown))
            }
            Answer::Refused(refusal @ (Refused::Conflict(_) | Refused::Mismatch)) => {
                let reply = refused(id, None, &refusal);
                self.drop_upload(transport, id);
                Ok(reply)
            }
            Answer::Refused(refusal) => Ok(refused(id, Some(upload), &refusal)),
        }
    }
}
