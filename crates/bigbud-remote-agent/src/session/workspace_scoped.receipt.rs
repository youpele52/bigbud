use super::{Permission, ScopedFiles, v1};
use crate::workspace::{
    WorkspaceError,
    scoped::{Publication, PublicationStatus, ReceiptStore, StagedCreate},
};

fn digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

/// A shape filter only: a publishing stage is still compared with its own pinned root.
#[cfg(unix)]
fn canonical_root(root: &str) -> bool {
    root.starts_with('/')
}

#[cfg(windows)]
fn canonical_root(root: &str) -> bool {
    crate::workspace::scoped::is_drive_absolute(root)
}

impl ScopedFiles {
    pub(super) fn publication(
        &mut self,
        request: &v1::ScopedPublicationRequest,
        epoch: &str,
    ) -> v1::Frame {
        let status = match self.run_publication(request, epoch) {
            Ok(PublicationStatus::Confirmed) => "confirmed",
            Ok(PublicationStatus::Retired) => "retired",
            Ok(PublicationStatus::Capacity) => "capacity",
            Ok(PublicationStatus::Denied) => "denied",
            Ok(PublicationStatus::Unknown) | Err(_) => "unknown",
        };
        let mut reply = v1::ScopedPublicationResponse {
            status: status.to_owned(),
            size: request.size,
            ..Default::default()
        };
        if request.request_id.len() <= 128 {
            reply.request_id = request.request_id.clone();
        }
        if digest(&request.publication_id)
            || ReceiptStore::v2_suffix(&request.publication_id).is_some()
        {
            reply.publication_id = request.publication_id.clone();
        }
        if digest(&request.version) {
            reply.version = request.version.clone();
        }
        v1::Frame {
            payload: Some(v1::frame::Payload::ScopedPublicationResponse(reply)),
        }
    }

    fn run_publication(
        &mut self,
        r: &v1::ScopedPublicationRequest,
        epoch: &str,
    ) -> Result<PublicationStatus, WorkspaceError> {
        let v2 = ReceiptStore::v2_suffix(&r.publication_id).is_some();
        if !self.negotiated
            || self.receipts.is_none()
            || r.agent_epoch != epoch
            || !(1..=128).contains(&r.request_id.len())
            || (!v2 && !digest(&r.publication_id))
            || !digest(&r.version)
            || r.size > 64 * 1024 * 1024
            || r.revision == 0
            || r.task_revision == 0
            || !(1..=256).contains(&r.host_id.len())
            || !(1..=128).contains(&r.account_id.len())
            || !(1..=96).contains(&r.root_identity.len())
            || r.canonical_root.len() > 4095
            || !canonical_root(&r.canonical_root)
            || !crate::workspace::names::editable_component(r.leaf.as_bytes())
        {
            return Err(WorkspaceError::ReadLeaseUnknown);
        }
        let claim = Publication {
            id: &r.publication_id,
            host: &r.host_id,
            account: &r.account_id,
            root: &r.canonical_root,
            root_id: &r.root_identity,
            leaf: &r.leaf,
            revision: r.revision,
            task_revision: r.task_revision,
            version: &r.version,
            size: r.size,
        };
        let stage = match r.action.as_str() {
            "status" | "retire"
                if (r.action == "status" || v2)
                    && r.handle.is_empty()
                    && r.binding_digest.is_empty()
                    && r.open_request_id.is_empty() =>
            {
                None
            }
            "publish"
                if digest(&r.handle)
                    && digest(&r.binding_digest)
                    && (1..=128).contains(&r.open_request_id.len()) =>
            {
                Some(self.consume_stage(r)?)
            }
            _ => return Err(WorkspaceError::ReadLeaseUnknown),
        };
        let store = self
            .receipts
            .as_ref()
            .ok_or(WorkspaceError::ReadLeaseUnknown)?;
        if v2 {
            return store.transact_v2(
                &claim,
                stage.map(|actual| (actual, r.handle.as_str())),
                r.action == "retire",
            );
        }
        store.transact(&claim, stage)
    }

    fn consume_stage(
        &mut self,
        r: &v1::ScopedPublicationRequest,
    ) -> Result<StagedCreate, WorkspaceError> {
        match self
            .take(&r.handle, &r.binding_digest, r.revision)
            .map_err(|_| WorkspaceError::ReadLeaseUnknown)?
        {
            Permission::Create(stage, version, id)
                if version == r.version && id == r.open_request_id =>
            {
                Ok(stage)
            }
            Permission::Copy(id, stream)
                if id == r.open_request_id
                    && stream.version == r.version
                    && stream.size == r.size =>
            {
                stream.seal(r.revision)
            }
            _ => Err(WorkspaceError::ReadLeaseUnknown),
        }
    }
}
