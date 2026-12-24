use super::{Payload, v1};
#[cfg(windows)]
#[path = "workspace_scoped.metadata.windows.rs"]
mod windows;
#[cfg(target_os = "linux")]
use std::io::Read;
#[cfg(target_os = "linux")]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

#[derive(PartialEq, Eq)]
pub(super) struct Identity {
    host: String,
    account: String,
}

// Match workspace_mode/inspect.sh. Never transmit or log the machine-id itself.
#[cfg(target_os = "linux")]
fn machine(path: &str) -> Option<String> {
    let file = std::fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.uid() != 0 || meta.mode() & 0o022 != 0 || meta.len() > 128 {
        return None;
    }
    let mut raw = String::new();
    file.take(129).read_to_string(&mut raw).ok()?;
    machine_identity(&raw)
}

#[cfg(any(all(test, unix), target_os = "linux"))]
fn machine_identity(raw: &str) -> Option<String> {
    let value = raw.trim_end_matches('\n');
    if raw.len() > 128
        || value.len() != 32
        || !value.bytes().all(|c| c.is_ascii_hexdigit())
        || value.bytes().all(|c| c == b'0')
    {
        return None;
    }
    Some(host_digest(&value.to_ascii_lowercase()))
}

fn host_digest(platform_id: &str) -> String {
    let input = format!("bigbud.machine-identity.v1\0{platform_id}");
    format!(
        "machine-v1:{}",
        crate::workspace::content_sha256(input.as_bytes())
    )
}

#[cfg(target_os = "macos")]
fn darwin_host() -> Option<String> {
    // Match the uppercase, hyphenated IOPlatformUUID used by @bigbud/shared/machineIdentity.
    // Do not spawn ioreg, accept an environment override or fall back to a hostname.
    let mut uuid = [0u8; 16];
    let timeout = libc::timespec {
        tv_sec: 1,
        tv_nsec: 0,
    };
    // SAFETY: gethostuuid writes exactly 16 bytes; timeout is initialized and live.
    if unsafe { libc::gethostuuid(uuid.as_mut_ptr(), &timeout) } != 0 || uuid == [0; 16] {
        return None;
    }
    let value = u128::from_be_bytes(uuid);
    Some(host_digest(&format!(
        "{:08X}-{:04X}-{:04X}-{:04X}-{:012X}",
        value >> 96,
        (value >> 80) as u16,
        (value >> 64) as u16,
        (value >> 48) as u16,
        value & 0xffff_ffff_ffff
    )))
}

impl Identity {
    pub(super) fn matches_owner(&self, host: &str, account: &str) -> bool {
        self.host == host && self.account == account
    }
    pub(super) fn current() -> Option<Self> {
        #[cfg(target_os = "linux")]
        let host = machine("/etc/machine-id").or_else(|| machine("/var/lib/dbus/machine-id"))?;
        #[cfg(target_os = "macos")]
        let host = darwin_host()?;
        #[cfg(windows)]
        return Some(Self {
            host: host_digest(&windows::machine_guid()?),
            account: format!("sid:{}", windows::account_sid()?),
        });
        #[cfg(unix)]
        // SAFETY: geteuid returns the calling process's effective account, with no arguments.
        let uid = unsafe { libc::geteuid() };
        #[cfg(unix)]
        Some(Self {
            host,
            account: format!("uid:{uid}"),
        })
    }

    pub(super) fn reply(&self, epoch: &str, r: &v1::ScopedMetadataRequest) -> v1::Frame {
        let mut reply = match self.probe(epoch, r) {
            Ok(value) => value,
            Err(code) => v1::ScopedMetadataResponse {
                error_code: code.to_owned(),
                ..Default::default()
            },
        };
        if r.request_id.len() <= 128 {
            reply.request_id = r.request_id.clone();
        }
        v1::Frame {
            payload: Some(Payload::ScopedMetadataResponse(reply)),
        }
    }

    fn probe(
        &self,
        epoch: &str,
        r: &v1::ScopedMetadataRequest,
    ) -> Result<v1::ScopedMetadataResponse, &'static str> {
        if r.request_id.is_empty()
            || r.request_id.len() > 128
            || epoch.is_empty()
            || r.agent_epoch != epoch
        {
            return Err("SCOPED_STALE");
        }
        let mut result = v1::ScopedMetadataResponse {
            agent_epoch: epoch.to_owned(),
            platform: if cfg!(target_os = "macos") {
                "darwin"
            } else if cfg!(windows) {
                "win32"
            } else {
                "linux"
            }
            .into(),
            host_identity: self.host.clone(),
            account_identity: self.account.clone(),
            ..Default::default()
        };
        if r.measure.is_some() && r.scope != "file" {
            return Err("SCOPED_UNAVAILABLE");
        }
        if r.scope.is_empty()
            && r.path.is_empty()
            && r.account_identity.is_empty()
            && r.host_identity.is_empty()
        {
            return Ok(result);
        }
        if r.host_identity != self.host || r.account_identity != self.account {
            return Err("SCOPED_STALE");
        }
        let probe = crate::workspace::scoped::inspect(&r.path, &r.scope, r.measure.is_some())
            .map_err(|_| "SCOPED_UNAVAILABLE")?;
        if let Some(pin) = &r.measure {
            if pin.root_identity != probe.root_id
                || probe.leaf_id.as_ref() != Some(&pin.leaf_identity)
            {
                return Err("SCOPED_STALE");
            }
            let size = probe
                .size
                .filter(|size| *size <= 64 * 1024)
                .ok_or("SCOPED_UNAVAILABLE")?;
            result.measurement = Some(v1::ScopedMeasurement {
                size_bytes: u32::try_from(size).map_err(|_| "SCOPED_UNAVAILABLE")?,
            });
        }
        result.scope = r.scope.clone();
        result.canonical_root = probe.root;
        result.root_identity = probe.root_id;
        result.leaf = probe.leaf;
        if let Some(leaf) = probe.leaf_id {
            result.leaf_identity = leaf;
        } else {
            result.absent = true;
        }
        Ok(result)
    }
}

#[cfg(all(test, unix))]
#[path = "workspace_scoped.metadata.tests.rs"]
mod tests;
