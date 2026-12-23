//! The new program's side of an in-place upgrade: the check the old program runs first, and
//! the start that continues its terminals.

use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixListener;
use std::path::Path;

use bigbud_protocol::handoff::HANDOFF_FORMAT;

use super::super::super::logging::SupervisorLogging;
use super::super::bootstrap::{self, Inherited};
use super::super::policy_loop::SupervisorOptions;
use super::file;
use crate::pty::claim_inherited;
use crate::session::DecodedHost;
use crate::state::{AgentState, supervisor_socket_path};
use crate::{AgentSession, identity};

/// The exact answer the old program expects from a build with this digest.
pub(super) fn check_line(digest: &str) -> String {
    format!("bigbud-upgrade\t{HANDOFF_FORMAT}\t{digest}")
}

fn load(path: &Path) -> io::Result<DecodedHost> {
    DecodedHost::decode(file::read(path)?)
        .map_err(|what| io::Error::new(io::ErrorKind::InvalidData, what))
}

/// `--check-upgrade [file]`: proves this build starts here and understands the saved host.
/// Changes nothing.
pub fn check_upgrade(saved: Option<&Path>) -> io::Result<String> {
    if let Some(saved) = saved {
        load(saved)?;
    }
    Ok(check_line(identity::build_digest()))
}

/// Runs the host with the terminals the previous program saved in `root`. `prepare` applies
/// the same session setup as an ordinary start.
pub fn resume_supervisor(root: &Path, prepare: impl FnOnce(&mut AgentSession)) -> io::Result<()> {
    let decoded = load(&file::path(root));
    // Read once, whatever it holds: a later start must never find it.
    file::discard(root)?;
    let decoded = decoded?;
    let listener = UnixListener::from(claim_inherited(decoded.listener_fd())?);
    let masters = decoded
        .master_fds()
        .into_iter()
        .map(|fd| fd.map(claim_inherited).transpose())
        .collect::<io::Result<Vec<Option<OwnedFd>>>>()?;
    let state = AgentState::resume(root, decoded.epoch()).map_err(io::Error::other)?;
    let logging = SupervisorLogging::start(root)?;
    let result = (|| {
        let mut session = AgentSession::with_epoch_and_journal(
            state.epoch().to_owned(),
            state.operation_journal_path(),
        )
        .map_err(io::Error::other)?;
        prepare(&mut session);
        let options = SupervisorOptions {
            exit_when_orphaned_and_empty: decoded.exit_when_orphaned_and_empty(),
        };
        let jobs = session.restore_host(root, decoded, masters);
        eprintln!(
            "terminal host upgraded to {} with {} running terminals",
            identity::build_version(),
            jobs.len()
        );
        let inherited = Inherited { listener, jobs };
        bootstrap::serve(
            session,
            &supervisor_socket_path(root),
            options,
            Some(inherited),
        )
    })();
    if let Err(error) = &result {
        eprintln!("{error}");
    }
    result.and(logging.finish())
}
