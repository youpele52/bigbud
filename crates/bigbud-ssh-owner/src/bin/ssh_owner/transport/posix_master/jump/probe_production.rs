//! U27 production host-key observation for one route leg. The bound system
//! `ssh` connects (over the prefix's forward for a later leg) with every
//! authentication method off and records the key the server presents in a
//! private capture file (`StrictHostKeyChecking=accept-new`). It never
//! authenticates, so it stops after key exchange and exits 255.

use super::*;
use crate::transport::host_key::HostKey;
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::OpenOptionsExt,
    process::Child,
};

const CAPTURE: &str = "host-key-observation";
const LABEL: &str = "observed";
/// U23 order: ed25519 first, then ECDSA, then RSA with SHA-2 only.
const ALGORITHMS: &str = "HostKeyAlgorithms=ssh-ed25519,ecdsa-sha2-nistp256,\
ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256";
const MAX_RECORD: u64 = 16 * 1024;

/// U27 step 4: a direct observation (through an approved ProxyCommand).
pub(in crate::transport) fn probe_direct(
    pending: &Transport,
    root: &Path,
    deadline: Instant,
) -> Result<Vec<HostKey>, ErrorCode> {
    probe(pending, root, None, deadline)
}

pub(super) fn probe(
    pending: &Transport,
    root: &Path,
    forward: Option<(session::forward::ForwardIo, UnixStream)>,
    deadline: Instant,
) -> Result<Vec<HostKey>, ErrorCode> {
    // U27 step 4: a target behind an approved ProxyCommand is observed through it.
    let proxy = pending.proxy_command_option()?;
    let capture = PrivatePaths::new_owner_private(root)?;
    let output = capture.socket.with_file_name(CAPTURE);
    let mut known_hosts = std::ffi::OsString::from("UserKnownHostsFile=");
    known_hosts.push(&output);
    let mut command = pending.images.ssh()?;
    command
        .env_clear()
        .env("LC_ALL", "C")
        .args([pending.family, "-N", "-T", "-F", "/dev/null", "-p"])
        .arg(pending.config.port.to_string())
        .args(["-l", "probe", "-o"])
        .arg(known_hosts)
        .args(["-o", ALGORITHMS])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for option in [
        "StrictHostKeyChecking=accept-new",
        "HostKeyAlias=observed",
        "HashKnownHosts=no",
        "GlobalKnownHostsFile=none",
        "KnownHostsCommand=none",
        "UpdateHostKeys=no",
        "CheckHostIP=no",
        "VerifyHostKeyDNS=no",
        "IdentityFile=none",
        "CertificateFile=none",
        "IdentityAgent=none",
        "BatchMode=yes",
        "PubkeyAuthentication=no",
        "PasswordAuthentication=no",
        "KbdInteractiveAuthentication=no",
        "GSSAPIAuthentication=no",
        "HostbasedAuthentication=no",
        "ControlMaster=no",
        "ControlPath=none",
        "ControlPersist=no",
        "ClearAllForwardings=yes",
        "ConnectTimeout=8",
        "ConnectionAttempts=1",
    ] {
        command.args(["-o", option]);
    }
    let result = (|| {
        let forwarded = forward.map(|(io, control)| {
            command
                .args(["-o", "ProxyCommand=-"])
                .stdin(Stdio::from(io.input))
                .stdout(Stdio::from(io.output));
            control
        });
        if let (None, Some(proxy)) = (&forwarded, &proxy) {
            command.arg("-o").arg(proxy);
        }
        command.args(["-o", "ProxyJump=none", "--", pending.host()]);
        if Instant::now() >= deadline {
            return Err(LOST);
        }
        let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
        let waited = wait(&mut child, deadline);
        drop(forwarded);
        waited?;
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&output)
            .map_err(|_| LOST)?;
        let mut bytes = Vec::new();
        file.take(MAX_RECORD)
            .read_to_end(&mut bytes)
            .map_err(|_| LOST)?;
        HostKey::from_keyscan_all(&bytes, LABEL).ok_or(LOST)
    })();
    // An unreaped probe keeps its private directory reserved.
    if matches!(result, Err(ErrorCode::OutcomeUnknown)) {
        return result;
    }
    match fs::remove_file(&output) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err(UNAVAILABLE),
    }
    capture.remove(None)?;
    result
}

/// Waits for the probe, which exits 255 once authentication is refused.
fn wait(child: &mut Child, deadline: Instant) -> Result<(), ErrorCode> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.code() == Some(255) => return Ok(()),
            Ok(Some(_)) => return Err(LOST),
            Ok(None) if Instant::now() < deadline => pause(deadline),
            _ => {
                let _ = child.kill();
                let end = Instant::now() + REAP_LIMIT;
                while Instant::now() < end {
                    if child.try_wait().is_ok_and(|status| status.is_some()) {
                        return Err(LOST);
                    }
                    pause(end);
                }
                return Err(ErrorCode::OutcomeUnknown);
            }
        }
    }
}
