//! Public descriptor validation; no network or credential access before admission.
use bigbud_mobile_protocol::https_authority;
use serde::Deserialize;

pub const HANDSHAKE_REVISION: u32 = 1;
const MOBILE_RPC_REVISION: u32 = 1;
const MAX_DESCRIPTOR_BYTES: usize = 256 * 1024;

#[derive(Deserialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
struct Authority {
    authority_id: String,
    key_fingerprint: String,
    key_epoch: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Descriptor {
    authority: Authority,
    installation_fingerprint: String,
    backend_version: String,
    mobile_capable: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Revisions {
    handshake_revision: u32,
    mobile_rpc_revision: u32,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Pin {
    origin: String,
    authority: Authority,
    installation: String,
}

impl Pin {
    pub fn origin(&self) -> &str {
        &self.origin
    }
    pub fn authority_id(&self) -> &str {
        &self.authority.authority_id
    }
    pub fn installation(&self) -> &str {
        &self.installation
    }
    pub fn key_fingerprint(&self) -> &str {
        &self.authority.key_fingerprint
    }
    pub fn key_epoch(&self) -> u64 {
        self.authority.key_epoch
    }
}

pub enum Admission {
    /// A proposal, not authorization to send a secret. Requires explicit confirmation.
    FirstSeen(Pin),
    Match,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum Rejection {
    #[error("invalid or changed origin")]
    Origin,
    #[error("invalid descriptor")]
    Invalid,
    #[error("incompatible mobile revision")]
    Unsupported,
    #[error("authority changed")]
    AuthorityChanged,
    #[error("installation changed")]
    DuplicateAuthority,
    #[error("rotation requires approval")]
    KeyRotated,
    #[error("inconsistent key")]
    KeyMismatch,
    #[error("mobile access unavailable")]
    Unavailable,
}

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn fingerprint(value: &str) -> bool {
    value
        .strip_prefix("sha256:")
        .is_some_and(|v| lower_hex(v, 64))
}

/// The caller checks the HTTP status, redirects and body limit while streaming.
/// Compare only against the pin selected for this exact canonical HTTPS origin.
pub fn inspect(origin: &str, body: &[u8], pinned: Option<&Pin>) -> Result<Admission, Rejection> {
    let host = https_authority(origin).ok_or(Rejection::Origin)?;
    if format!("https://{host}") != origin
        || pinned.is_some_and(|p| p.origin != origin)
        || host.split_once(':').is_some_and(|(_, port)| {
            !port.bytes().all(|c| c.is_ascii_digit()) || port.starts_with('0')
        })
    {
        return Err(Rejection::Origin);
    }
    if body.len() > MAX_DESCRIPTOR_BYTES {
        return Err(Rejection::Invalid);
    }
    let versions: Revisions = serde_json::from_slice(body).map_err(|_| Rejection::Invalid)?;
    if versions.handshake_revision != HANDSHAKE_REVISION
        || versions.mobile_rpc_revision != MOBILE_RPC_REVISION
    {
        return Err(Rejection::Unsupported);
    }
    let d: Descriptor = serde_json::from_slice(body).map_err(|_| Rejection::Invalid)?;
    if !lower_hex(&d.authority.authority_id, 32)
        || !fingerprint(&d.authority.key_fingerprint)
        || !fingerprint(&d.installation_fingerprint)
        || !(1..=9_007_199_254_740_991).contains(&d.authority.key_epoch)
        || d.backend_version.trim().is_empty()
        || d.backend_version.trim() != d.backend_version
    {
        return Err(Rejection::Invalid);
    }
    if let Some(pin) = pinned {
        let old = &pin.authority;
        if old.authority_id != d.authority.authority_id {
            return Err(Rejection::AuthorityChanged);
        }
        if pin.installation != d.installation_fingerprint {
            return Err(Rejection::DuplicateAuthority);
        }
        if old.key_epoch < d.authority.key_epoch
            && old.key_fingerprint != d.authority.key_fingerprint
        {
            return Err(Rejection::KeyRotated);
        }
        if *old != d.authority {
            return Err(Rejection::KeyMismatch);
        }
    }
    if !d.mobile_capable {
        return Err(Rejection::Unavailable);
    }
    match pinned {
        Some(_) => Ok(Admission::Match),
        None => Ok(Admission::FirstSeen(Pin {
            origin: origin.to_owned(),
            authority: d.authority,
            installation: d.installation_fingerprint,
        })),
    }
}
