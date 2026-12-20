//! One scope table per dedicated connection, never shared by supervisor clients.
use super::{AgentSession, v1};

#[path = "workspace_scoped.copy.rs"]
mod copy;
#[path = "workspace_scoped.create.rs"]
mod create;
#[path = "workspace_scoped.list.rs"]
mod list;
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
#[path = "workspace_scoped.receipt.rs"]
mod receipt;
#[cfg(any(
    target_os = "linux",
    all(target_os = "macos", target_arch = "aarch64"),
    windows
))]
#[path = "workspace_scoped.stdio.rs"]
pub(crate) mod stdio;

#[cfg(test)]
#[path = "workspace_scoped.tests.rs"]
mod tests;

#[derive(Default)]
pub(super) struct ScopedFiles {
    dedicated: bool,
    negotiated: bool,
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    receipts: Option<crate::workspace::scoped::ReceiptStore>,
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    leases: std::collections::HashMap<String, Lease>,
}

impl AgentSession {
    /// Call only from the dedicated stdio owner, never a shared supervisor.
    pub fn enable_dedicated_scoped_files(&mut self) {
        self.scoped_files.dedicated = cfg!(any(target_os = "linux", target_os = "macos", windows));
    }

    /// Only the explicit --ephemeral launch may opt into the dedicated receipt path.
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    pub fn enable_scoped_publication_receipts(&mut self) {
        self.scoped_files.receipts = crate::workspace::scoped::ReceiptStore::configured();
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
enum Permission {
    Copy(String, Box<crate::workspace::scoped::CopyStream>),
    List(crate::workspace::scoped::ExactDirectory, usize),
    Read(crate::workspace::scoped::ExactRead, usize),
    Create(crate::workspace::scoped::StagedCreate, String, String),
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
struct Lease {
    permission: Permission,
    digest: String,
    revision: u64,
    expires: std::time::Instant,
}

fn response(request_id: String, result: Result<v1::ScopedReadResponse, &str>) -> v1::Frame {
    let mut reply = match result {
        Ok(reply) => reply,
        Err(code) => v1::ScopedReadResponse {
            error_code: code.to_owned(),
            ..Default::default()
        },
    };
    if request_id.len() <= 128 {
        reply.request_id = request_id;
    }
    v1::Frame {
        payload: Some(v1::frame::Payload::ScopedReadResponse(reply)),
    }
}

impl ScopedFiles {
    pub(super) fn dispatch(
        &mut self,
        payload: &v1::frame::Payload,
        epoch: &str,
    ) -> Option<v1::Frame> {
        match payload {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            v1::frame::Payload::ScopedPublicationRequest(request) => {
                Some(self.publication(request, epoch))
            }
            v1::frame::Payload::ScopedCopyOpenRequest(request) => {
                Some(self.open_copy(request, epoch))
            }
            v1::frame::Payload::ScopedCopyStepRequest(request) => {
                Some(self.step_copy(request, epoch))
            }
            v1::frame::Payload::ScopedCreateStageRequest(request) => {
                Some(self.stage_create(request.clone(), epoch))
            }
            v1::frame::Payload::ScopedCreateReleaseRequest(request) => {
                Some(self.release_create(request, epoch))
            }
            v1::frame::Payload::ScopedCreatePublishRequest(request) => {
                Some(self.publish_create(request.clone()))
            }
            v1::frame::Payload::ScopedListBindRequest(request) => {
                Some(self.bind_list(request.clone(), epoch))
            }
            v1::frame::Payload::ScopedListRequest(request) => {
                Some(self.consume_list(request.clone()))
            }
            v1::frame::Payload::ScopedReadBindRequest(request) => {
                Some(self.bind(request.clone(), epoch))
            }
            v1::frame::Payload::ScopedReadRequest(request) => Some(self.consume(request.clone())),
            _ => None,
        }
    }

    pub(super) fn negotiate(
        &mut self,
        hello: &v1::ClientHello,
        capabilities: &mut Vec<v1::Capability>,
    ) {
        #[cfg(any(target_os = "linux", target_os = "macos", windows))]
        self.leases.clear();
        self.negotiated = self.dedicated
            && hello.protocol_minor >= 12
            && !hello.connection_id.is_empty()
            && hello.max_frame_bytes >= 1024 * 1024;
        // An invalid configured v2 directory is not an older owner: never
        // advertise a weaker create protocol or accept an unjournalled fallback.
        #[cfg(any(target_os = "linux", target_os = "macos", windows))]
        if self
            .receipts
            .as_ref()
            .is_some_and(|store| !store.recyclable())
        {
            self.negotiated = false;
        }
        if self.negotiated {
            for name in [
                "workspace.scoped-read",
                "workspace.scoped-create",
                "workspace.scoped-list",
            ] {
                capabilities.push(v1::Capability {
                    name: name.into(),
                    major: 1,
                    minor: match name {
                        "workspace.scoped-read" => 1,
                        #[cfg(any(target_os = "linux", target_os = "macos", windows))]
                        "workspace.scoped-create" if self.receipts.is_some() => 4,
                        "workspace.scoped-create" => 2,
                        _ => 0,
                    },
                });
            }
        }
    }

    pub(super) fn bind(&mut self, request: v1::ScopedReadBindRequest, epoch: &str) -> v1::Frame {
        let result = if !self.negotiated
            || request.agent_epoch != epoch
            || request.request_id.is_empty()
            || request.request_id.len() > 128
        {
            Err("SCOPED_UNAVAILABLE")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.open(&request)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        response(request.request_id, result)
    }

    pub(super) fn consume(&mut self, request: v1::ScopedReadRequest) -> v1::Frame {
        let result = if !self.negotiated
            || request.request_id.is_empty()
            || request.request_id.len() > 128
        {
            Err("SCOPED_UNAVAILABLE")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.read(&request)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        response(request.request_id, result)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
impl ScopedFiles {
    fn open(
        &mut self,
        r: &v1::ScopedReadBindRequest,
    ) -> Result<v1::ScopedReadResponse, &'static str> {
        if r.revision == 0
            || r.root_identity.len() > 96
            || r.leaf_identity.len() > 96
            || r.binding_digest.len() != 64
            || !r.binding_digest.bytes().all(|c| c.is_ascii_hexdigit())
            || !(1..=crate::workspace::MAX_WRITE_BYTES).contains(&(r.max_bytes as usize))
        {
            return Err("SCOPED_INVALID");
        }
        self.ensure_capacity()?;
        let file = crate::workspace::scoped::ExactRead::bind_verified(
            &r.canonical_root,
            &r.root_identity,
            &r.relative_path,
            &r.leaf_identity,
            r.revision,
        )
        .map_err(|_| "SCOPED_STALE")?;
        let handle = self.issue(
            Permission::Read(file, r.max_bytes as usize),
            &r.binding_digest,
            r.revision,
        )?;
        Ok(v1::ScopedReadResponse {
            handle,
            binding_digest: r.binding_digest.clone(),
            ..Default::default()
        })
    }

    fn ensure_capacity(&mut self) -> Result<(), &'static str> {
        use std::time::Instant;
        let now = Instant::now();
        self.leases.retain(|_, l| l.expires > now);
        if self.leases.len() >= 16 {
            return Err("SCOPED_BUSY");
        }
        Ok(())
    }

    fn issue(
        &mut self,
        permission: Permission,
        digest: &str,
        revision: u64,
    ) -> Result<String, &'static str> {
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let handle = random_label().map_err(|_| "SCOPED_UNAVAILABLE")?;
        if self
            .leases
            .insert(
                handle.clone(),
                Lease {
                    permission,
                    digest: digest.to_owned(),
                    revision,
                    expires: now + Duration::from_secs(10),
                },
            )
            .is_some()
        {
            self.leases.remove(&handle);
            return Err("SCOPED_UNAVAILABLE");
        }
        Ok(handle)
    }

    fn take(
        &mut self,
        handle: &str,
        digest: &str,
        revision: u64,
    ) -> Result<Permission, &'static str> {
        let lease = self.leases.remove(handle).ok_or("SCOPED_STALE")?;
        if lease.expires <= std::time::Instant::now()
            || lease.digest != digest
            || lease.revision != revision
        {
            return Err("SCOPED_STALE");
        }
        Ok(lease.permission)
    }

    fn read(&mut self, r: &v1::ScopedReadRequest) -> Result<v1::ScopedReadResponse, &'static str> {
        let Permission::Read(file, limit) = self.take(&r.handle, &r.binding_digest, r.revision)?
        else {
            return Err("SCOPED_STALE");
        };
        let content = file.read(r.revision, limit).map_err(|e| match e {
            crate::workspace::WorkspaceError::TransferLimitExceeded => "SCOPED_LIMIT",
            _ => "SCOPED_STALE",
        })?;
        Ok(v1::ScopedReadResponse {
            handle: r.handle.clone(),
            binding_digest: r.binding_digest.clone(),
            sha256: crate::workspace::content_sha256(&content),
            content,
            ..Default::default()
        })
    }
}

#[cfg(windows)]
fn random_label() -> std::io::Result<String> {
    let mut token = [0u8; 32];
    // SAFETY: ProcessPrng fills exactly `token.len()` writable bytes and cannot fail.
    unsafe {
        windows_sys::Win32::Security::Cryptography::ProcessPrng(token.as_mut_ptr(), token.len())
    };
    Ok(crate::workspace::content_sha256(&token))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn random_label() -> std::io::Result<String> {
    use std::io::Read;
    let mut token = [0; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut token)?;
    Ok(crate::workspace::content_sha256(&token))
}
