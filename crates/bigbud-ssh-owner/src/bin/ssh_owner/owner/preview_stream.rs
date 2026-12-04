//! Read-only preview channels on the selected target generation. Socket buffers
//! provide backpressure; no owner control reply or worker holds file contents.
use super::{ErrorCode, Outcome, Owner, lease_worker::Worker};
use crate::owner_provider_lease::local_guard;
use crate::{Token, owner_git_upload as channel, transport::workspace, v1};
use std::{collections::HashMap, os::fd::OwnedFd, process::Stdio, time::Duration};

#[derive(Default)]
pub(crate) struct Leases(HashMap<Token, Worker<channel::Outcome>>);

impl Leases {
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }
    pub(super) fn prune(&mut self) {
        self.0.retain(|_, worker| {
            matches!(worker.settled(), None | Some(channel::Outcome::Unconfirmed))
        });
    }
    fn close(&mut self, token: Token) -> Result<(), ErrorCode> {
        // A later open may already have pruned this confirmed-exited worker.
        let Some(worker) = self.0.get_mut(&token) else {
            return Ok(());
        };
        match worker.retire() {
            None | Some(channel::Outcome::Unconfirmed) => Err(ErrorCode::OutcomeUnknown),
            Some(_) => {
                self.0.remove(&token);
                Ok(())
            }
        }
    }
    pub(crate) fn revoke(&mut self) -> Result<(), ErrorCode> {
        let mut result = Ok(());
        for token in self.0.keys().copied().collect::<Vec<_>>() {
            result = result.and(self.close(token));
        }
        result
    }
}

impl Owner {
    pub(super) fn preview_stream(
        &mut self,
        request: &v1::WorkspaceRead,
    ) -> Result<Outcome, ErrorCode> {
        use v1::workspace_read::Read;
        let (token, open) = match &request.read {
            Some(Read::PreviewStreamOpen(id)) => (id, true),
            Some(Read::PreviewStreamClose(id)) => (id, false),
            _ => return Err(ErrorCode::InvalidOperands),
        };
        let token: Token = token
            .as_slice()
            .try_into()
            .map_err(|_| ErrorCode::InvalidOperands)?;
        let mut reply = v1::WorkspaceFile::default();
        if open {
            self.lanes.previews.prune();
            if self.lanes.previews.len() >= 4 || self.lanes.previews.0.contains_key(&token) {
                return Err(ErrorCode::SessionQuota);
            }
            let transport = super::present(&self.transport)?;
            let command = workspace::preview_stream_command(transport, request)?;
            transport.revalidate_policy()?;
            let mut pinned = transport.pinned_ssh("-T")?;
            pinned.command.args(["--", transport.host(), &command]);
            let (socket, listener) = channel::listen().map_err(|_| ErrorCode::OwnerUnavailable)?;
            reply.preview_socket = Some(
                socket
                    .path()
                    .to_str()
                    .ok_or(ErrorCode::OwnerUnavailable)?
                    .to_owned(),
            );
            let worker = Worker::spawn(
                "bigbud-file-preview",
                channel::Outcome::Unconfirmed,
                move |signals| {
                    let (stream, cleanup) = match channel::accept_once(socket, listener, &|| {
                        signals.cancelled()
                    }) {
                        Ok(pair) => pair,
                        Err(channel::Unaccepted::Cancelled) => return channel::Outcome::Cancelled,
                        Err(channel::Unaccepted::Lost) => return channel::Outcome::Lost,
                        Err(channel::Unaccepted::Unconfirmed) => {
                            return channel::Outcome::Unconfirmed;
                        }
                    };
                    if cleanup.is_err() {
                        return channel::Outcome::Unconfirmed;
                    }
                    let Ok(input) = stream.try_clone() else {
                        return channel::Outcome::Lost;
                    };
                    let Ok(mut guard) = local_guard::wrap(&pinned.command) else {
                        return channel::Outcome::Lost;
                    };
                    let spawned = guard
                        .command
                        .stdin(Stdio::from(OwnedFd::from(input)))
                        .stdout(Stdio::from(OwnedFd::from(stream)))
                        .stderr(Stdio::null())
                        .spawn();
                    drop(guard.command);
                    drop(guard.reader);
                    let Ok(mut child) = spawned else {
                        return channel::Outcome::Rejected(ErrorCode::OwnerUnavailable);
                    };
                    signals.streaming();
                    let result = channel::supervise(
                        &mut child,
                        || signals.cancelled(),
                        Some(Duration::from_secs(1800)),
                    );
                    drop(guard.owner_alive);
                    drop(pinned);
                    result
                },
            )
            .map_err(|_| ErrorCode::OwnerUnavailable)?;
            self.lanes.previews.0.insert(token, worker);
        } else {
            self.lanes.previews.close(token)?;
        }
        Ok(Outcome::ProofWorkspaceFile(reply))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_generation_cannot_cancel_a_live_stream_and_retirement_reaps_it() {
        let token = [7; 32];
        let mut old = Leases::default();
        let mut replacement = Leases::default();
        let worker = Worker::spawn(
            "preview-generation-test",
            channel::Outcome::Unconfirmed,
            |signals| {
                while !signals.cancelled() {
                    std::thread::park_timeout(Duration::from_millis(2));
                }
                channel::Outcome::Cancelled
            },
        )
        .expect("spawn worker");
        old.0.insert(token, worker);
        replacement
            .close(token)
            .expect("close is idempotent on its own lane");
        old.prune();
        assert_eq!(old.len(), 1);
        old.revoke().expect("generation teardown confirms reap");
        assert_eq!(old.len(), 0);
    }
}
