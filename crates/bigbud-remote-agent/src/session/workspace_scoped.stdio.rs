//! Linux, arm64 macOS and Windows private stdio. The trusted owner pins the executable and owns the
//! pipes. This mode has no generic session, journal, shell, workers or listeners.
use super::{ScopedFiles, random_label, v1};
use bigbud_protocol::{
    DEFAULT_MAX_FRAME_BYTES, PROTOCOL_MAJOR, PROTOCOL_MINOR, read_frame, write_frame,
};
use std::io::{self, Read, Write};
use v1::frame::Payload;

#[path = "workspace_scoped.metadata.rs"]
mod metadata;

fn refused() -> io::Error {
    io::Error::other("scoped workspace protocol refused")
}

#[cfg(target_os = "macos")]
#[path = "workspace_scoped.stdio.darwin.rs"]
mod darwin;
#[cfg(target_os = "macos")]
use darwin::private_stream;

#[cfg(target_os = "linux")]
fn private_stream(fd: libc::c_int) -> bool {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: fd is a standard stream and stat is writable for exactly one stat buffer.
    if unsafe { libc::fstat(fd, stat.as_mut_ptr()) } != 0 {
        return false;
    }
    // SAFETY: successful fstat initialized stat.
    let kind = unsafe { stat.assume_init() }.st_mode & libc::S_IFMT;
    if kind == libc::S_IFIFO {
        let mut fs = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // SAFETY: fs is writable, and only inspected after fstatfs succeeds. Linux
        // PIPEFS_MAGIC distinguishes anonymous pipes from named filesystem FIFOs.
        return unsafe {
            libc::fstatfs(fd, fs.as_mut_ptr()) == 0 && fs.assume_init().f_type == 0x50495045
        };
    }
    if kind != libc::S_IFSOCK {
        return false;
    }
    let mut domain: libc::c_int = 0;
    let mut length = std::mem::size_of_val(&domain) as libc::socklen_t;
    // SAFETY: the length describes this writable domain integer. Only local socket
    // pairs (used for child stdio by some launchers) are accepted, never TCP.
    let status = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_DOMAIN,
            std::ptr::from_mut(&mut domain).cast(),
            &mut length,
        )
    };
    status == 0 && domain == libc::AF_UNIX
}

#[cfg(windows)]
#[path = "workspace_scoped.stdio.windows.rs"]
mod windows;

pub fn run_scoped_workspace_stdio() -> io::Result<()> {
    #[cfg(unix)]
    let private = private_stream(libc::STDIN_FILENO) && private_stream(libc::STDOUT_FILENO);
    #[cfg(windows)]
    let private = windows::private_stdio();
    if !private {
        return Err(refused());
    }
    serve(io::stdin().lock(), io::stdout().lock())
}

fn hello(client: &v1::ClientHello, files: &mut ScopedFiles, epoch: &str) -> io::Result<v1::Frame> {
    if client.protocol_major != PROTOCOL_MAJOR
        || client.client_instance_id.is_empty()
        || client.client_instance_id.len() > 256
        || client.connection_id.len() > 256
    {
        return Err(refused());
    }
    let mut capabilities = Vec::new();
    files.dedicated = true;
    files.negotiate(client, &mut capabilities);
    if !files.negotiated {
        return Err(refused());
    }
    for name in ["workspace.scoped-metadata", "workspace.scoped-only"] {
        capabilities.push(v1::Capability {
            name: name.into(),
            major: 1,
            minor: u32::from(name == "workspace.scoped-metadata"),
        });
    }
    let (process_id, process_start_time_ms) = super::super::process_identity::current();
    Ok(v1::Frame {
        payload: Some(Payload::AgentHello(v1::AgentHello {
            protocol_major: PROTOCOL_MAJOR,
            protocol_minor: PROTOCOL_MINOR,
            agent_version: crate::identity::build_version().to_owned(),
            build_digest: crate::identity::build_digest().to_owned(),
            os: std::env::consts::OS.to_owned(),
            architecture: std::env::consts::ARCH.to_owned(),
            agent_instance_id: format!("scoped-{process_id}"),
            agent_epoch: epoch.to_owned(),
            capabilities,
            max_frame_bytes: DEFAULT_MAX_FRAME_BYTES as u64,
            max_operation_output_bytes: crate::workspace::MAX_WRITE_BYTES as u64,
            max_journal_bytes: 0,
            process_id,
            process_start_time_ms,
        })),
    })
}

fn serve(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let first = read_frame(&mut input, DEFAULT_MAX_FRAME_BYTES).map_err(|_| refused())?;
    let Some(Payload::ClientHello(client)) = first.and_then(|frame| frame.payload) else {
        return Err(refused());
    };
    let epoch = random_label()?;
    let mut files = ScopedFiles {
        receipts: crate::workspace::scoped::ReceiptStore::configured(),
        ..Default::default()
    };
    let reply = hello(&client, &mut files, &epoch)?;
    let identity = metadata::Identity::current().ok_or_else(refused)?;
    write_frame(&mut output, &reply, DEFAULT_MAX_FRAME_BYTES).map_err(|_| refused())?;
    while let Some(frame) =
        read_frame(&mut input, DEFAULT_MAX_FRAME_BYTES).map_err(|_| refused())?
    {
        if metadata::Identity::current().as_ref() != Some(&identity) {
            return Err(refused());
        }
        let answer = match frame.payload.as_ref().ok_or_else(refused)? {
            Payload::ScopedMetadataRequest(request) => identity.reply(&epoch, request),
            Payload::ScopedPublicationRequest(request)
                if !identity.matches_owner(&request.host_id, &request.account_id) =>
            {
                return Err(refused());
            }
            // Deliberately never call AgentSession::handle, even for an unknown frame.
            payload => files.dispatch(payload, &epoch).ok_or_else(refused)?,
        };
        write_frame(&mut output, &answer, DEFAULT_MAX_FRAME_BYTES).map_err(|_| refused())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedicated_hello_is_distinct_and_all_non_scoped_requests_fail_closed() {
        let mut files = ScopedFiles::default();
        let mut client = super::super::tests::hello();
        client.protocol_minor = 11;
        assert!(hello(&client, &mut files, "epoch").is_err());
        client.protocol_minor = 12;
        let Some(Payload::AgentHello(accepted)) =
            hello(&client, &mut files, "epoch").unwrap().payload
        else {
            panic!("expected scoped hello")
        };
        let mut names = accepted
            .capabilities
            .into_iter()
            .map(|cap| {
                assert_eq!(
                    (cap.major, cap.minor),
                    (
                        1,
                        match cap.name.as_str() {
                            "workspace.scoped-read" | "workspace.scoped-metadata" => 1,
                            "workspace.scoped-create" => 2,
                            _ => 0,
                        }
                    )
                );
                cap.name
            })
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(
            names,
            [
                "workspace.scoped-create",
                "workspace.scoped-list",
                "workspace.scoped-metadata",
                "workspace.scoped-only",
                "workspace.scoped-read"
            ]
        );
        for forbidden in [
            Payload::ClientHello(client),
            Payload::DiagnosticRequest(Default::default()),
            Payload::ProcessRequest(Default::default()),
            Payload::PtyCreateRequest(Default::default()),
            Payload::WorkspaceOpenRequest(Default::default()),
            Payload::ReadFileRequest(Default::default()),
            Payload::WriteFileRequest(Default::default()),
            Payload::ServiceLeaseStartRequest(Default::default()),
            Payload::SupervisorShutdownRequest(Default::default()),
            Payload::TransferOpenRequest(Default::default()),
        ] {
            assert!(files.dispatch(&forbidden, "epoch").is_none());
        }
    }
}
