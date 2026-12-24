#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use super::Permission;
use super::{ScopedFiles, v1};

fn response(request_id: String, result: Result<v1::ScopedListResponse, &str>) -> v1::Frame {
    let mut reply = match result {
        Ok(reply) => reply,
        Err(code) => v1::ScopedListResponse {
            error_code: code.to_owned(),
            ..Default::default()
        },
    };
    if request_id.len() <= 128 {
        reply.request_id = request_id;
    }
    v1::Frame {
        payload: Some(v1::frame::Payload::ScopedListResponse(reply)),
    }
}

impl ScopedFiles {
    pub(in super::super) fn bind_list(
        &mut self,
        r: v1::ScopedListBindRequest,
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
                self.open_list(&r)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
            {
                Err("SCOPED_UNAVAILABLE")
            }
        };
        response(r.request_id, result)
    }

    pub(in super::super) fn consume_list(&mut self, r: v1::ScopedListRequest) -> v1::Frame {
        let result = if !self.negotiated || r.request_id.is_empty() || r.request_id.len() > 128 {
            Err("SCOPED_UNAVAILABLE")
        } else {
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            {
                self.list(&r)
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
    fn open_list(
        &mut self,
        r: &v1::ScopedListBindRequest,
    ) -> Result<v1::ScopedListResponse, &'static str> {
        if r.revision == 0
            || r.root_identity.len() > 96
            || r.binding_digest.len() != 64
            || !r.binding_digest.bytes().all(|c| c.is_ascii_hexdigit())
            || !(1..=256).contains(&r.max_entries)
        {
            return Err("SCOPED_INVALID");
        }
        self.ensure_capacity()?;
        let dir =
            crate::workspace::scoped::ExactDirectory::bind(&r.canonical_root, &r.root_identity)
                .map_err(|_| "SCOPED_STALE")?;
        let handle = self.issue(
            Permission::List(dir, r.max_entries as usize),
            &r.binding_digest,
            r.revision,
        )?;
        Ok(v1::ScopedListResponse {
            handle,
            binding_digest: r.binding_digest.clone(),
            ..Default::default()
        })
    }

    fn list(&mut self, r: &v1::ScopedListRequest) -> Result<v1::ScopedListResponse, &'static str> {
        let Permission::List(directory, limit) =
            self.take(&r.handle, &r.binding_digest, r.revision)?
        else {
            return Err("SCOPED_STALE");
        };
        let (children, truncated) = directory.list(limit).map_err(|_| "SCOPED_STALE")?;
        let entries = children
            .into_iter()
            .map(|child| v1::ScopedListEntry {
                name: child.name,
                kind: if child.directory { "directory" } else { "file" }.into(),
                identity: child.identity,
            })
            .collect();
        Ok(v1::ScopedListResponse {
            handle: r.handle.clone(),
            binding_digest: r.binding_digest.clone(),
            entries,
            truncated,
            ..Default::default()
        })
    }
}
