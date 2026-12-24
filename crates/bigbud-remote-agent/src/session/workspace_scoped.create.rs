#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use super::Permission;
use super::{ScopedFiles, v1};

fn response(request_id: String, result: Result<v1::ScopedCreateResponse, &str>) -> v1::Frame {
    let mut reply = match result {
        Ok(reply) => reply,
        Err(code) => v1::ScopedCreateResponse {
            error_code: code.to_owned(),
            ..Default::default()
        },
    };
    if request_id.len() <= 128 {
        reply.request_id = request_id;
    }
    v1::Frame {
        payload: Some(v1::frame::Payload::ScopedCreateResponse(reply)),
    }
}

impl ScopedFiles {
    pub(in super::super) fn stage_create(
        &mut self,
        r: v1::ScopedCreateStageRequest,
        epoch: &str,
    ) -> v1::Frame {
        let result = if !self.negotiated
            || r.request_id.is_empty()
            || r.request_id.len() > 128
            || r.agent_epoch != epoch
        {
            Err("SCOPED_UNAVAILABLE")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.stage(&r)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        response(r.request_id, result)
    }

    pub(in super::super) fn publish_create(
        &mut self,
        r: v1::ScopedCreatePublishRequest,
    ) -> v1::Frame {
        let result = if !self.negotiated || r.request_id.is_empty() || r.request_id.len() > 128 {
            Err("SCOPED_UNAVAILABLE")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.publish(&r)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        response(r.request_id, result)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
impl ScopedFiles {
    fn stage(
        &mut self,
        r: &v1::ScopedCreateStageRequest,
    ) -> Result<v1::ScopedCreateResponse, &'static str> {
        use crate::workspace::{
            MAX_WRITE_BYTES, WorkspaceError, content_sha256, scoped::StagedCreate,
        };
        if r.revision == 0
            || r.root_identity.len() > 96
            || r.binding_digest.len() != 64
            || !r.binding_digest.bytes().all(|c| c.is_ascii_hexdigit())
            || r.content.len() > MAX_WRITE_BYTES
            || r.sha256 != content_sha256(&r.content)
        {
            return Err("SCOPED_INVALID");
        }
        self.ensure_capacity()?;
        if self.leases.values().any(
            |lease| matches!(&lease.permission, Permission::Create(_,_,id) if id==&r.request_id),
        ) {
            return Err("SCOPED_INVALID");
        }
        let stage = StagedCreate::prepare(
            &r.canonical_root,
            &r.root_identity,
            &r.leaf,
            r.revision,
            &r.content,
        )
        .map_err(|e| match e {
            WorkspaceError::AlreadyExists => "SCOPED_CONFLICT",
            WorkspaceError::FileChanged => "SCOPED_STALE",
            _ => "SCOPED_UNAVAILABLE",
        })?;
        let handle = self.issue(
            Permission::Create(stage, r.sha256.clone(), r.request_id.clone()),
            &r.binding_digest,
            r.revision,
        )?;
        Ok(v1::ScopedCreateResponse {
            handle,
            binding_digest: r.binding_digest.clone(),
            sha256: r.sha256.clone(),
            ..Default::default()
        })
    }

    fn publish(
        &mut self,
        r: &v1::ScopedCreatePublishRequest,
    ) -> Result<v1::ScopedCreateResponse, &'static str> {
        use crate::workspace::WorkspaceError;
        let Permission::Create(stage, sha256, _) =
            self.take(&r.handle, &r.binding_digest, r.revision)?
        else {
            return Err("SCOPED_STALE");
        };
        stage.publish(r.revision).map_err(|e| match e {
            WorkspaceError::AlreadyExists => "SCOPED_CONFLICT",
            WorkspaceError::FileChanged => "SCOPED_STALE",
            _ => "SCOPED_UNKNOWN",
        })?;
        Ok(v1::ScopedCreateResponse {
            handle: r.handle.clone(),
            sha256,
            binding_digest: r.binding_digest.clone(),
            published: true,
            ..Default::default()
        })
    }
}

impl ScopedFiles {
    pub(in super::super) fn release_create(
        &mut self,
        r: &v1::ScopedCreateReleaseRequest,
        epoch: &str,
    ) -> v1::Frame {
        let valid = self.negotiated
            && r.agent_epoch == epoch
            && r.revision != 0
            && (1..=128).contains(&r.request_id.len())
            && (1..=128).contains(&r.stage_request_id.len())
            && [&r.binding_digest, &r.sha256]
                .iter()
                .all(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_hexdigit()));
        #[cfg(any(target_os = "linux", target_os = "macos", windows))]
        let released = valid && self.drop_stage(r);
        #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
        let released = {
            let _ = valid;
            false
        };
        let mut reply = v1::ScopedCreateReleaseResponse {
            released,
            ..Default::default()
        };
        if r.request_id.len() <= 128 {
            reply.request_id = r.request_id.clone();
        }
        if r.stage_request_id.len() <= 128 {
            reply.stage_request_id = r.stage_request_id.clone();
        }
        if !released {
            reply.error_code = "SCOPED_STALE".to_owned();
        }
        v1::Frame {
            payload: Some(v1::frame::Payload::ScopedCreateReleaseResponse(reply)),
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    fn drop_stage(&mut self, r: &v1::ScopedCreateReleaseRequest) -> bool {
        // Bounded table. Match by the caller's unique stage request ID, not by
        // path or digest alone: two invocations may have identical content.
        let Some((handle,lease))=self.leases.iter().find(|(_,lease)|matches!(&lease.permission, Permission::Create(_,_,id) if id==&r.stage_request_id)) else {return true;};
        if (!r.handle.is_empty() && handle != &r.handle)
            || lease.revision != r.revision
            || lease.digest != r.binding_digest
            || !matches!(&lease.permission,Permission::Create(_,sha,_) if sha==&r.sha256)
        {
            return false;
        }
        let handle = handle.clone();
        // Dropping the private unlinked descriptor is the only cleanup operation.
        self.leases.remove(&handle).is_some()
    }
}
