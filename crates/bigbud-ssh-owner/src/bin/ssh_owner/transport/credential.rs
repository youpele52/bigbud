//! In-app credential state of one target transport (v1.credential.proto).
//!
//! A target needs a credential when its descriptor names password
//! authentication (POSIX owners only; U3 keeps Windows key-only) or when its
//! identity file is encrypted. The secret itself never reaches this module:
//! the owner's credential master consumes it once through the askpass helper.
//! What this module keeps is the control path of that verified master, so every
//! other lease of the target multiplexes over it, and the typed refusal for a
//! credential target without one.

use super::{ErrorCode, HostKey, Transport, trust_store};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};

/// What a target needs before any SSH process may start for it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum CredentialMode {
    #[default]
    None,
    Password,
    KeyPassphrase,
}

impl CredentialMode {
    /// Key mode needs a passphrase exactly when its identity is encrypted.
    pub(crate) fn of_identity(identity: &Path) -> Self {
        if identity_is_encrypted(identity) {
            Self::KeyPassphrase
        } else {
            Self::None
        }
    }
}

/// The control path of the target's verified master: the unlocked credential
/// master, or a key target's master. Shared by the transport (readers) and the
/// master (publish on ready, clear on reap).
///
/// While a key target's master is still starting (spawned, not yet verified and
/// published), its other commands are answered `target_connecting` instead of each
/// dialling and authenticating on its own; the mark ends with the start's own bound.
#[derive(Clone, Default)]
pub(crate) struct MuxPath(Arc<Mutex<Option<Published>>>, Arc<Mutex<Option<Instant>>>);

struct Published {
    path: PathBuf,
    /// Every master is bound to the host key it verified. A command that reads
    /// a different pin never rides it.
    key: HostKey,
}

impl MuxPath {
    /// A verified master (credential or key), bound to the host key it verified.
    pub(super) fn publish(&self, path: PathBuf, key: HostKey) {
        self.set(Some(Published { path, key }));
        self.clear_starting();
    }

    pub(crate) fn clear(&self) {
        self.set(None);
        self.clear_starting();
    }

    /// A key master was spawned and is not verified yet; `until` is its start bound.
    pub(super) fn mark_starting(&self, until: Instant) {
        if let Ok(mut slot) = self.1.lock() {
            *slot = Some(until);
        }
    }

    /// The start ended (published, failed or reaped).
    pub(super) fn clear_starting(&self) {
        if let Ok(mut slot) = self.1.lock() {
            *slot = None;
        }
    }

    fn starting(&self) -> bool {
        self.1
            .lock()
            .ok()
            .and_then(|slot| *slot)
            .is_some_and(|until| Instant::now() < until)
    }

    fn set(&self, value: Option<Published>) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = value;
        }
    }

    pub(crate) fn get(&self) -> Option<PathBuf> {
        self.0
            .lock()
            .ok()
            .and_then(|slot| slot.as_ref().map(|published| published.path.clone()))
    }

    /// The path for a command that read `key` as the pin; none when the master
    /// was verified against another key.
    pub(super) fn get_for(&self, key: &HostKey) -> Option<PathBuf> {
        let slot = self.0.lock().ok()?;
        let published = slot.as_ref()?;
        (published.key == *key).then(|| published.path.clone())
    }
}

const MAX_KEY_BYTES: u64 = 64 * 1024;
const OPENSSH_BEGIN: &str = "-----BEGIN OPENSSH PRIVATE KEY-----";
const OPENSSH_END: &str = "-----END OPENSSH PRIVATE KEY-----";
const OPENSSH_MAGIC: &[u8] = b"openssh-key-v1\0";

/// Whether the private key at `path` is passphrase-protected. Unreadable or
/// unrecognized files are treated as unencrypted: the key-mode handshake then
/// reports its own typed failure, and nothing is guessed from prompt text.
pub(crate) fn identity_is_encrypted(path: &Path) -> bool {
    let mut text = String::new();
    let Ok(file) = File::open(path) else {
        return false;
    };
    if file.take(MAX_KEY_BYTES).read_to_string(&mut text).is_err() {
        return false;
    }
    if text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----")
        || text.contains("Proc-Type: 4,ENCRYPTED")
    {
        return true;
    }
    let Some(body) = text
        .split_once(OPENSSH_BEGIN)
        .and_then(|(_, rest)| rest.split_once(OPENSSH_END))
        .map(|(body, _)| body)
    else {
        return false;
    };
    let Some(bytes) = decode_base64(body) else {
        return false;
    };
    // magic, then the length-prefixed cipher name.
    let Some(rest) = bytes.strip_prefix(OPENSSH_MAGIC) else {
        return false;
    };
    let Some((length, rest)) = rest.split_first_chunk::<4>() else {
        return false;
    };
    let length = u32::from_be_bytes(*length) as usize;
    rest.get(..length).is_some_and(|cipher| cipher != b"none")
}

fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut buffer, mut bits) = (0u32, 0u32);
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return None,
        };
        buffer = (buffer << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

impl Transport {
    /// The descriptor named password authentication for this target.
    pub(crate) fn require_password_credential(&mut self) {
        self.credential = CredentialMode::Password;
    }

    pub(crate) fn credential_mode(&self) -> CredentialMode {
        self.credential
    }

    pub(crate) fn credential_mux(&self) -> &MuxPath {
        &self.mux
    }

    /// The identity a passphrase prompt names (`-i` argument order).
    pub(crate) fn credential_identity(&self) -> Option<&Path> {
        self.identities.first_path()
    }

    /// For a credential target, the unlocked master's control path when that
    /// master verified exactly `pin`; otherwise a typed refusal before any SSH
    /// process starts. `None` for a key-only target (see
    /// [`Transport::key_master_route`]).
    pub(super) fn credential_route(
        &self,
        pin: &trust_store::Pin,
    ) -> Result<Option<PathBuf>, ErrorCode> {
        match self.credential {
            CredentialMode::None => Ok(None),
            CredentialMode::Password | CredentialMode::KeyPassphrase => self
                .mux
                .get_for(&pin.key)
                .map(Some)
                .ok_or_else(|| self.credential_refusal()),
        }
    }

    /// A credential target has no unlocked master: refused before any spawn.
    pub(super) fn require_credential_master(&self) -> Result<(), ErrorCode> {
        match self.credential {
            CredentialMode::None => Ok(()),
            _ if self.mux.get().is_some() => Ok(()),
            _ => Err(self.credential_refusal()),
        }
    }

    /// Why a credential target without its unlocked master is refused:
    /// `credential_required`, unless a leg of its route (each hop, then the
    /// destination) has no pin yet. That is `trust_required`, so the user
    /// confirms the host key before entering a password or passphrase (the
    /// unlock itself needs the pin); the client's `inspectTrust` names the leg.
    /// Only the local trust stores are read, never the network. An unreadable
    /// trust source (or certificate trust) stays `credential_required`: the
    /// master's own pin read decides.
    fn credential_refusal(&self) -> ErrorCode {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let hops = self.jump_route().map_or(&[][..], |route| route.hops());
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let hops: &[Transport] = &[];
        let unpinned = hops
            .iter()
            .chain(std::iter::once(self))
            .any(|leg| matches!(leg.pin(), Ok(None)));
        if unpinned {
            ErrorCode::TrustRequired
        } else {
            ErrorCode::CredentialRequired
        }
    }

    /// A key target's verified master, once one is open, carries its other
    /// commands, so a burst authenticates once instead of once per command. The
    /// master must have verified the same pinned key this command just read;
    /// otherwise, and before any master, the command dials on its own. A mux
    /// session the server refuses (`MaxSessions`) falls back to its own
    /// connection in OpenSSH, which a key target can authenticate.
    ///
    /// While the master is still starting there is nothing to ride yet: the command is
    /// answered `target_connecting` (owner-enforced) instead of dialling on its own, and
    /// the client asks again shortly.
    pub(super) fn key_master_route(
        &self,
        pin: &trust_store::Pin,
    ) -> Result<Option<PathBuf>, ErrorCode> {
        if self.credential != CredentialMode::None {
            return Ok(None);
        }
        match self.mux.get_for(&pin.key) {
            Some(path) => Ok(Some(path)),
            None if self.mux.starting() => Err(ErrorCode::TargetConnecting),
            None => Ok(None),
        }
    }
}

#[cfg(test)]
#[path = "credential.route.tests.rs"]
mod route_tests;
#[cfg(test)]
#[path = "credential.tests.rs"]
mod tests;
