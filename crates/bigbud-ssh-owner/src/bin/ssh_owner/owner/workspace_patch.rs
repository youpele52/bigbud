//! E4c patch saves over Direct SSH on the target's own lane (Request 220, Reply 120).
//!
//! The lane is bound to the target's generation: a change (Connect, Disconnect) turns every
//! upload into an orphan whose staged files are removed, best effort, on Disconnect (while the
//! master still runs) or by the next patch request for the target, which also sweeps the
//! folders recently staged in for files idle over 10 minutes. Staged files survive only on a
//! host the owner can't reach then, or after an owner restart (the lane is in memory); the
//! host recipe's own 10 minute sweep removes them on the next save in that folder.
//! Parts arrive in frames of at most 48 KiB; the owner buffers them and sends the host 1 MiB
//! parts, so `received` is what the owner holds (host bytes plus its buffer). A failed host
//! step drops the buffer, and the client resumes from the `received` a status reports. After
//! an owner restart the client begins again naming the upload id: the host's staged bytes are
//! re-attached when the id was issued for the same binding (its last 8 bytes digest it).

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use bigbud_remote_agent::workspace::{PatchBinding, PatchEdit};
use sha2::{Digest, Sha256};

use crate::transport::{
    Transport,
    workspace::patch_recipe::{self as recipe, Answer, Refused, Step},
};
use crate::v1::{
    ErrorCode, WorkspacePatchRefusal as Refusal, WorkspacePatchRequest, WorkspacePatchState,
};

/// The Direct SSH cap (decision 1): the largest base or result a patch save handles.
pub(crate) const PATCH_MAX_BYTES: u64 = 256 * 1024 * 1024;
/// Live uploads per target. Settled ones make room; live ones are never evicted (finding 8).
const MAX_UPLOADS: usize = 8;
const UPLOAD_IDLE: Duration = Duration::from_secs(10 * 60);
const SPACE_MARGIN: u64 = 16 * 1024 * 1024;
/// Orphans remembered for removal; beyond this their folders are swept instead (finding 12).
const MAX_ORPHANS: usize = 64;
/// Folders recently staged in, swept for stale files on Connect and Disconnect.
const MAX_RECENT_FOLDERS: usize = 16;

pub(super) const STATE_UPLOADING: u32 = 1;
pub(super) const STATE_COMPOSING: u32 = 2;
pub(super) const STATE_COMPOSED: u32 = 3;
pub(super) const STATE_COMMITTED: u32 = 4;
pub(super) const STATE_ABORTED: u32 = 5;

pub(super) struct Upload {
    pub(super) root: String,
    pub(super) path: String,
    pub(super) binding: PatchBinding,
    pub(super) inserted_total: u64,
    pub(super) received: u64,
    pending: Vec<u8>,
    pub(super) composed: u64,
    pub(super) cursor: (usize, u64),
    pub(super) stage_started: bool,
    pub(super) state: u32,
    last_used: Instant,
}

#[derive(Default)]
pub(crate) struct PatchLane {
    generation: Option<crate::Token>,
    uploads: HashMap<String, Upload>,
    /// (root, path, id) of uploads a generation change, Disconnect or idleness cut off.
    orphans: Vec<(String, String, String)>,
    /// (root, path) of recent uploads, one per folder, newest last.
    recent: VecDeque<(String, String)>,
    /// A generation change happened: sweep the recent folders on the next request.
    sweep_due: bool,
}

fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

impl PatchLane {
    /// Disconnect or a generation change: every upload is cut off and becomes an orphan.
    pub(crate) fn orphan_all(&mut self) {
        let cut: Vec<(String, Upload)> = self.uploads.drain().collect();
        for (id, upload) in cut {
            if upload.state != STATE_COMMITTED {
                self.orphan(upload.root, upload.path, id);
            }
        }
        self.sweep_due = true;
    }

    pub(super) fn bind(&mut self, generation: crate::Token) {
        if self.generation != Some(generation) {
            self.orphan_all();
            self.generation = Some(generation);
        }
    }

    /// An upload that has not committed yet; a rebuilt target would cut it off.
    pub(crate) fn has_open_uploads(&self) -> bool {
        self.uploads
            .values()
            .any(|upload| upload.state != STATE_COMMITTED)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(value: &str) -> Vec<u8> {
    (0..value.len() / 2)
        .filter_map(|index| u8::from_str_radix(value.get(index * 2..index * 2 + 2)?, 16).ok())
        .collect()
}

fn digest8(root: &str, binding: &PatchBinding) -> String {
    let mut hasher = Sha256::new();
    for part in [
        root,
        &binding.path,
        &binding.base_sha256,
        &binding.result_sha256,
    ] {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    hasher.update(binding.base_size.to_be_bytes());
    hasher.update(binding.result_size.to_be_bytes());
    for edit in &binding.edits {
        hasher.update(edit.offset.to_be_bytes());
        hasher.update(edit.delete_length.to_be_bytes());
        hasher.update(edit.insert_length.to_be_bytes());
    }
    hex(hasher.finalize().get(..8).unwrap_or_default())
}

fn state(id: &str, upload: Option<&Upload>, refusal: Refusal) -> WorkspacePatchState {
    WorkspacePatchState {
        upload_id: unhex(id),
        state: upload.map_or(STATE_ABORTED, |upload| upload.state),
        received: upload.map_or(0, |upload| upload.received + upload.pending.len() as u64),
        composed: upload.map_or(0, |upload| upload.composed),
        refusal: refusal as i32,
        current_sha256: Vec::new(),
        result_sha256: upload
            .filter(|upload| upload.state == STATE_COMMITTED)
            .map(|upload| unhex(&upload.binding.result_sha256))
            .unwrap_or_default(),
    }
}

fn refused(id: &str, upload: Option<&Upload>, refusal: &Refused) -> WorkspacePatchState {
    let mut reply = state(id, upload, refusal_code(refusal));
    match refusal {
        Refused::Conflict(Some(hash)) => reply.current_sha256 = unhex(hash),
        Refused::OutOfOrder(held) => reply.received = *held,
        _ => {}
    }
    reply
}

fn refusal_code(refusal: &Refused) -> Refusal {
    match refusal {
        Refused::Conflict(_) => Refusal::Conflict,
        Refused::Space => Refusal::InsufficientSpace,
        Refused::HardLinked => Refusal::HardLinked,
        Refused::FileNotWritable => Refusal::FileNotWritable,
        Refused::FolderNotWritable => Refusal::FolderNotWritable,
        Refused::Attributes => Refusal::ExtendedAttributes,
        Refused::Owner => Refusal::ForeignOwner,
        Refused::UploadUnknown | Refused::Restart(_) => Refusal::UploadUnknown,
        Refused::OutOfOrder(_) => Refusal::OutOfOrder,
        Refused::Mismatch => Refusal::PatchMismatch,
        Refused::HostTool => Refusal::HostToolUnavailable,
        Refused::NotRegular => Refusal::NotRegular,
        Refused::Busy => Refusal::Busy,
        Refused::Staging | Refused::Io => Refusal::Invalid,
    }
}

/// One patch request on the current target. `admit` checks the root and path.
pub(super) fn handle(
    lane: &mut PatchLane,
    transport: &Transport,
    request: WorkspacePatchRequest,
) -> Result<WorkspacePatchState, ErrorCode> {
    let root = recipe::admit(
        transport,
        &request.workspace_root,
        &request.relative_path,
        request.transfer_stage,
    )?;
    let now = Instant::now();
    lane.sweep(transport, now);
    let id = hex(&request.upload_id);
    if !id.is_empty() && id.len() != 32 {
        return Err(ErrorCode::InvalidOperands);
    }
    match request.step {
        1 => lane.begin(transport, &root, &request, now),
        2 => lane.part(transport, &id, &request, now),
        3 => lane.compose(transport, &id, now),
        4 => lane.commit(transport, &id, now),
        5 => Ok(match lane.uploads.get_mut(&id) {
            Some(upload) => {
                upload.last_used = now;
                state(&id, Some(upload), Refusal::None)
            }
            None => state(&id, None, Refusal::UploadUnknown),
        }),
        6 if id.len() == 32 => {
            lane.uploads.remove(&id);
            recipe::run(transport, &root, &request.relative_path, &id, &Step::Abort)?;
            Ok(state(&id, None, Refusal::None))
        }
        _ => Err(ErrorCode::InvalidOperands),
    }
}

impl PatchLane {
    /// Removes idle uploads and orphans, and after a generation change sweeps the recent
    /// folders (best effort: what fails is retried on a later request, and the host recipe's
    /// own 10 minute rule sweeps a folder on its next begin).
    fn sweep(&mut self, transport: &Transport, now: Instant) {
        let idle: Vec<String> = self
            .uploads
            .iter()
            .filter(|(_, upload)| now.duration_since(upload.last_used) >= UPLOAD_IDLE)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            if let Some(upload) = self.uploads.remove(&id)
                && upload.state != STATE_COMMITTED
            {
                self.orphan(upload.root, upload.path, id);
            }
        }
        self.run_clean_up(transport);
    }

    /// Room for one more upload: only a settled (committed) one is dropped for it, never a live
    /// one (review finding 8). False when every slot holds a live upload.
    pub(super) fn make_room(&mut self) -> bool {
        while self.uploads.len() >= MAX_UPLOADS {
            let settled = self
                .uploads
                .iter()
                .filter(|(_, upload)| upload.state == STATE_COMMITTED)
                .min_by_key(|(_, upload)| upload.last_used)
                .map(|(id, _)| id.clone());
            let Some(settled) = settled else {
                return false;
            };
            self.uploads.remove(&settled);
        }
        true
    }

    /// The host no longer has this upload's staged files: forget it, so the client's next
    /// begin starts over instead of re-attaching to it forever (review finding 4).
    pub(super) fn forget(&mut self, id: &str) -> WorkspacePatchState {
        self.uploads.remove(id);
        state(id, None, Refusal::UploadUnknown)
    }

    fn drop_upload(&mut self, transport: &Transport, id: &str) {
        if let Some(upload) = self.uploads.remove(id) {
            let _ = recipe::run(transport, &upload.root, &upload.path, id, &Step::Abort);
        }
    }

    fn begin(
        &mut self,
        transport: &Transport,
        root: &str,
        request: &WorkspacePatchRequest,
        now: Instant,
    ) -> Result<WorkspacePatchState, ErrorCode> {
        let hash = |bytes: &[u8]| (bytes.len() == 32).then(|| hex(bytes));
        let (Some(base_sha256), Some(result_sha256)) =
            (hash(&request.base_sha256), hash(&request.result_sha256))
        else {
            return Err(ErrorCode::InvalidOperands);
        };
        let binding = PatchBinding {
            path: request.relative_path.clone(),
            base_sha256,
            base_size: request.base_size,
            result_sha256,
            result_size: request.result_size,
            edits: request
                .edits
                .iter()
                .map(|edit| PatchEdit {
                    offset: edit.offset,
                    delete_length: edit.delete_length,
                    insert_length: edit.insert_length,
                })
                .collect(),
        };
        if binding.base_size > PATCH_MAX_BYTES || binding.result_size > PATCH_MAX_BYTES {
            return Err(ErrorCode::WorkspaceFileTooLarge);
        }
        let inserted_total = binding.validate().map_err(|_| ErrorCode::InvalidOperands)?;
        let requested = hex(&request.upload_id);
        let resume = !requested.is_empty();
        let id = if resume {
            if requested.get(16..) != Some(digest8(root, &binding).as_str()) {
                return Ok(state(&requested, None, Refusal::UploadUnknown));
            }
            if let Some(upload) = self.uploads.get_mut(&requested)
                && upload.root == root
            {
                upload.last_used = now;
                return Ok(state(&requested, Some(upload), Refusal::None));
            }
            requested
        } else {
            let nonce = crate::random_token().map_err(|_| ErrorCode::OwnerUnavailable)?;
            format!("{}{}", hex(&nonce[..8]), digest8(root, &binding))
        };
        if !self.make_room() {
            return Ok(state(&id, None, Refusal::TooManySaves));
        }
        let needed = binding.result_size + inserted_total + SPACE_MARGIN;
        let step = Step::Begin {
            resume,
            needed_kib: needed.div_ceil(1024),
            base_size: binding.base_size,
        };
        let received = match recipe::run(transport, root, &binding.path, &id, &step)? {
            Answer::Ok(held) => held.min(inserted_total),
            Answer::Refused(refusal) => return Ok(refused(&id, None, &refusal)),
            Answer::Saved(_) => return Err(ErrorCode::WorkspaceWriteFailed),
        };
        let upload = Upload {
            root: root.to_owned(),
            path: binding.path.clone(),
            binding,
            inserted_total,
            received,
            pending: Vec::new(),
            composed: 0,
            cursor: (0, 0),
            stage_started: false,
            state: STATE_UPLOADING,
            last_used: now,
        };
        let reply = state(&id, Some(&upload), Refusal::None);
        self.remember(upload.root.clone(), upload.path.clone());
        self.uploads.insert(id, upload);
        Ok(reply)
    }
}

#[path = "workspace_patch.cleanup.rs"]
mod cleanup;
#[path = "workspace_patch.steps.rs"]
mod steps;

#[cfg(test)]
#[path = "workspace_patch.tests.rs"]
mod tests;
