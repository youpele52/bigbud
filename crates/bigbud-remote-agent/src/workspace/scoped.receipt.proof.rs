//! The publication receipt format shared by the Unix and Windows owners. Only hashes are
//! stored: a record proves that this owner published (or was denied) one exact claim, and
//! anything torn, foreign or unverifiable reads as unknown. File handling stays per platform.
//!
//! Legacy v1 is one journal of fixed-size slots. V2 is one exclusively-created slot file per
//! hashed ticket inside a private directory. Both use the same 160-byte slot layout:
//! `key | value | intent | terminal | committed`, 32 bytes each.
use std::ffi::CStr;

use sha2::{Digest, Sha256};

use super::WorkspaceError;
use super::content_sha256;

pub(crate) const MAGIC: &[u8] = b"bigbud.scoped-publications.v1\n";
pub(crate) const SLOT: usize = 160;
pub(crate) const CAPACITY: usize = 8192;
// Single-component names, as C strings for the Unix `*at` calls.
pub(crate) const V1_NAME: &CStr = c".bigbud-scoped-publications-v1";
pub(crate) const V2_DIRECTORY: &CStr = c".bigbud-scoped-publications-v2";
pub(crate) const V2_GUARD: &CStr = c".bigbud-format";
pub(crate) const V2_PREFIX: &str = ".bigbud-receipt-";
pub(crate) const V2_FORMAT: &[u8] = b"bigbud.scoped-publications.v2\n";
pub(crate) const TERMINAL_OFFSET: u64 = 96;
pub(crate) const COMMITTED_OFFSET: u64 = 128;

pub(crate) struct Publication<'a> {
    pub id: &'a str,
    pub host: &'a str,
    pub account: &'a str,
    pub root: &'a str,
    pub root_id: &'a str,
    pub leaf: &'a str,
    pub revision: u64,
    pub task_revision: u64,
    pub version: &'a str,
    pub size: u64,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum PublicationStatus {
    Confirmed,
    Retired,
    Capacity,
    Denied,
    Unknown,
}

/// The outcome of looking a claim up in a v1 journal.
pub(crate) enum Lookup {
    /// No slot carries this ticket.
    Absent,
    /// A slot carries this ticket but not this exact, committed claim.
    Unknown,
    /// A committed slot for this exact claim.
    Found(PublicationStatus),
}

pub(crate) fn valid_digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

/// The hash-only v2 slot file name for a ticket.
pub(crate) fn v2_slot_name(id: &str) -> String {
    format!("{V2_PREFIX}{}", content_sha256(id.as_bytes()))
}

/// `v2:<base>:<suffix>` tickets; the suffix must be the digest of the publish handle.
pub(crate) fn v2_suffix(id: &str) -> Option<&str> {
    let (base, suffix) = id.strip_prefix("v2:")?.split_once(':')?;
    (valid_digest(base) && valid_digest(suffix)).then_some(suffix)
}

/// A v2 publish handle is accepted only for the ticket that names its digest.
pub(crate) fn v2_handle_matches(id: &str, handle: &str) -> bool {
    v2_suffix(id)
        .is_some_and(|suffix| valid_digest(handle) && content_sha256(handle.as_bytes()) == suffix)
}

pub(crate) fn checksum(key: &[u8], value: &[u8], kind: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(MAGIC)
        .chain_update(kind)
        .chain_update(key)
        .chain_update(value)
        .finalize()
        .into()
}

pub(crate) struct Proof {
    pub key: [u8; 32],
    pub value: [u8; 32],
}

impl Proof {
    pub(crate) fn new(c: &Publication<'_>, directory: &str) -> Self {
        let mut hash = Sha256::new();
        for item in [
            directory, c.host, c.account, c.root, c.root_id, c.leaf, c.version,
        ] {
            hash.update((item.len() as u64).to_be_bytes());
            hash.update(item.as_bytes());
        }
        for item in [c.revision, c.task_revision, c.size] {
            hash.update(item.to_be_bytes());
        }
        Self {
            key: Sha256::digest(c.id.as_bytes()).into(),
            value: hash.finalize().into(),
        }
    }

    /// The intent record written before publication is attempted.
    pub(crate) fn pending(&self) -> [u8; SLOT] {
        let mut bytes = [0; SLOT];
        bytes[..32].copy_from_slice(&self.key);
        bytes[32..64].copy_from_slice(&self.value);
        bytes[64..96].copy_from_slice(&checksum(&self.key, &self.value, b"intent"));
        bytes
    }

    pub(crate) fn seal(&self, status: PublicationStatus) -> [u8; 32] {
        let kind: &[u8] = match status {
            PublicationStatus::Confirmed => b"confirmed",
            PublicationStatus::Denied => b"denied",
            PublicationStatus::Unknown
            | PublicationStatus::Retired
            | PublicationStatus::Capacity => return [0; 32],
        };
        checksum(&self.key, &self.value, kind)
    }

    /// The committed marker; install it only after the terminal record is durable.
    pub(crate) fn committed(&self, terminal: &[u8; 32]) -> [u8; 32] {
        checksum(&self.key, terminal, b"committed")
    }

    fn status(&self, bytes: &[u8]) -> PublicationStatus {
        for status in [PublicationStatus::Confirmed, PublicationStatus::Denied] {
            if bytes == self.seal(status) {
                return status;
            }
        }
        PublicationStatus::Unknown
    }

    /// Scans v1 slots. A slot with a broken intent checksum fails the whole journal closed.
    pub(crate) fn lookup(&self, slots: &[u8]) -> Result<Lookup, WorkspaceError> {
        if !slots.len().is_multiple_of(SLOT) {
            return Err(WorkspaceError::FileChanged);
        }
        for entry in slots.chunks_exact(SLOT) {
            let [key, value, intent, terminal, committed] = entry.as_chunks::<32>().0 else {
                return Err(WorkspaceError::FileChanged);
            };
            if checksum(key, value, b"intent") != *intent {
                return Err(WorkspaceError::FileChanged);
            }
            if *key != self.key {
                continue;
            }
            if *value != self.value || checksum(key, terminal, b"committed") != *committed {
                return Ok(Lookup::Unknown);
            }
            return Ok(Lookup::Found(self.status(terminal)));
        }
        Ok(Lookup::Absent)
    }

    /// Reads one v2 slot; anything but this exact committed claim is unknown.
    pub(crate) fn slot_status(&self, entry: &[u8; SLOT]) -> PublicationStatus {
        let [key, value, intent, terminal, committed] = entry.as_chunks::<32>().0 else {
            return PublicationStatus::Unknown;
        };
        if *key != self.key
            || *value != self.value
            || checksum(key, value, b"intent") != *intent
            || checksum(key, terminal, b"committed") != *committed
        {
            return PublicationStatus::Unknown;
        }
        self.status(terminal)
    }
}
