#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use super::Permission;
use super::{ScopedFiles, v1};
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use crate::workspace::{
    WorkspaceError,
    scoped::{CopyStream, ExactRead, StagedCreate},
};

type Reply = Result<v1::ScopedCopyResponse, &'static str>;

fn valid(
    files: &ScopedFiles,
    id: &str,
    digest: &str,
    revision: u64,
    requested: &str,
    epoch: &str,
) -> bool {
    files.negotiated
        && (1..=128).contains(&id.len())
        && digest.len() == 64
        && digest.bytes().all(|c| c.is_ascii_hexdigit())
        && revision > 0
        && requested == epoch
}

fn answer(id: &str, result: Reply) -> v1::Frame {
    let mut reply = match result {
        Ok(reply) => reply,
        Err(code) => v1::ScopedCopyResponse {
            error_code: code.to_owned(),
            ..Default::default()
        },
    };
    if id.len() <= 128 {
        reply.request_id = id.to_owned();
    }
    v1::Frame {
        payload: Some(v1::frame::Payload::ScopedCopyResponse(reply)),
    }
}

impl ScopedFiles {
    pub(in super::super) fn open_copy(
        &mut self,
        r: &v1::ScopedCopyOpenRequest,
        epoch: &str,
    ) -> v1::Frame {
        let result = if !valid(
            self,
            &r.request_id,
            &r.binding_digest,
            r.revision,
            &r.agent_epoch,
            epoch,
        ) {
            Err("SCOPED_INVALID")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.start(r)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        answer(&r.request_id, result)
    }

    pub(in super::super) fn step_copy(
        &mut self,
        r: &v1::ScopedCopyStepRequest,
        epoch: &str,
    ) -> v1::Frame {
        let result = if !valid(
            self,
            &r.request_id,
            &r.binding_digest,
            r.revision,
            &r.agent_epoch,
            epoch,
        ) {
            Err("SCOPED_INVALID")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.step(r)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        answer(&r.request_id, result)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn code(error: WorkspaceError) -> &'static str {
    match error {
        WorkspaceError::AlreadyExists => "SCOPED_CONFLICT",
        WorkspaceError::TransferLimitExceeded => "SCOPED_LIMIT",
        WorkspaceError::UnknownOutcome(_) | WorkspaceError::Io(_) => "SCOPED_UNKNOWN",
        _ => "SCOPED_STALE",
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
impl ScopedFiles {
    fn start(&mut self, r: &v1::ScopedCopyOpenRequest) -> Reply {
        self.ensure_capacity()?;
        let mut active = 0;
        for lease in self.leases.values() {
            if let Permission::Copy(id, _) = &lease.permission {
                if id == &r.request_id {
                    return Err("SCOPED_INVALID");
                }
                active += 1;
            }
        }
        if active >= 4 {
            return Err("SCOPED_BUSY");
        }
        if r.leaf.is_empty()
            || r.leaf.contains('/')
            || r.root_identity.len() > 96
            || r.leaf_identity.len() > 96
            || r.expected_version.len() > 64
        {
            return Err("SCOPED_INVALID");
        }
        let stream = match r.role.as_str() {
            "read" if !r.leaf_identity.is_empty() => {
                let file = ExactRead::bind_verified(
                    &r.canonical_root,
                    &r.root_identity,
                    &r.leaf,
                    &r.leaf_identity,
                    r.revision,
                )
                .map_err(code)?;
                let reader = CopyStream::reader(file, r.revision).map_err(code)?;
                if (r.expected_version.is_empty() && r.expected_size != 0)
                    || (!r.expected_version.is_empty()
                        && (r.expected_version != reader.version || r.expected_size != reader.size))
                {
                    return Err("SCOPED_STALE");
                }
                reader
            }
            "create" if r.leaf_identity.is_empty() => {
                let stage = StagedCreate::prepare(
                    &r.canonical_root,
                    &r.root_identity,
                    &r.leaf,
                    r.revision,
                    &[],
                )
                .map_err(code)?;
                CopyStream::writer(stage, r.expected_size, r.expected_version.clone())
                    .map_err(code)?
            }
            _ => return Err("SCOPED_INVALID"),
        };
        let mut reply = v1::ScopedCopyResponse {
            binding_digest: r.binding_digest.clone(),
            size: stream.size,
            version: stream.version.clone(),
            digest: stream.digest(),
            ..Default::default()
        };
        reply.handle = self.issue(
            Permission::Copy(r.request_id.clone(), Box::new(stream)),
            &r.binding_digest,
            r.revision,
        )?;
        Ok(reply)
    }

    fn step(&mut self, r: &v1::ScopedCopyStepRequest) -> Reply {
        if !(1..=128).contains(&r.open_request_id.len()) || r.handle.len() > 64 {
            return Err("SCOPED_INVALID");
        }
        let found=self.leases.iter().find(|(_,lease)|matches!(&lease.permission,Permission::Copy(id,_) if id==&r.open_request_id));
        if r.action == "close" {
            if let Some((handle, lease)) = found {
                if (!r.handle.is_empty() && &r.handle != handle)
                    || lease.digest != r.binding_digest
                    || lease.revision != r.revision
                {
                    return Err("SCOPED_STALE");
                }
                let handle = handle.clone();
                self.leases.remove(&handle).ok_or("SCOPED_STALE")?;
            }
            return Ok(v1::ScopedCopyResponse {
                handle: r.handle.clone(),
                binding_digest: r.binding_digest.clone(),
                closed: true,
                ..Default::default()
            });
        }
        let (handle, lease) = found.ok_or("SCOPED_STALE")?;
        if &r.handle != handle || lease.digest != r.binding_digest || lease.revision != r.revision {
            return Err("SCOPED_STALE");
        }
        // Take before I/O. Any rejection terminates this stream. Publication is
        // consumed exactly once, including a failed or uncertain publication.
        let Permission::Copy(id, mut stream) =
            self.take(&r.handle, &r.binding_digest, r.revision)?
        else {
            return Err("SCOPED_STALE");
        };
        if r.offset != stream.offset || r.digest != stream.digest() {
            return Err("SCOPED_STALE");
        }
        let mut reply = v1::ScopedCopyResponse {
            handle: r.handle.clone(),
            binding_digest: r.binding_digest.clone(),
            size: stream.size,
            version: stream.version.clone(),
            ..Default::default()
        };
        match r.action.as_str() {
            "read" if r.content.is_empty() => {
                reply.content = stream.read(r.revision, r.limit as usize).map_err(code)?
            }
            "write" if r.limit == 0 => stream.write(r.revision, &r.content).map_err(code)?,
            "attest" if r.limit == 0 && r.content.is_empty() => {
                stream.attest(r.revision).map_err(code)?
            }
            "publish" if r.limit == 0 && r.content.is_empty() => {
                reply.digest = stream.digest();
                reply.offset = stream.offset;
                stream.publish(r.revision).map_err(code)?;
                reply.published = true;
                return Ok(reply);
            }
            _ => return Err("SCOPED_INVALID"),
        }
        reply.digest = stream.digest();
        reply.offset = stream.offset;
        let previous = self.leases.insert(
            r.handle.clone(),
            super::Lease {
                permission: Permission::Copy(id, stream),
                digest: r.binding_digest.clone(),
                revision: r.revision,
                expires: std::time::Instant::now() + std::time::Duration::from_secs(30),
            },
        );
        debug_assert!(previous.is_none());
        Ok(reply)
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
#[path = "workspace_scoped.copy.tests.rs"]
mod tests;
