use super::shutdown_response;
use crate::AgentSession;
#[cfg(unix)]
use crate::transfer::TransferWorkers;
use bigbud_protocol::v1;
use bigbud_workspace_watch::WorkspaceWatchRegistry;
use std::collections::HashMap;
use std::collections::HashSet;
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream as Stream;
#[cfg(windows)]
#[path = "windows.rs"]
mod windows;
use std::path::Path;
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use windows::Stream;
pub(super) type Writer = Arc<writer::OutboundWriter>;
#[path = "writer.rs"]
mod writer;
pub(super) type Subscribers = Arc<Mutex<HashMap<String, Vec<Arc<subscription::Subscription>>>>>;
#[path = "admission.rs"]
mod admission;
#[path = "attach.rs"]
mod attach;
#[path = "detach.rs"]
mod detach;
#[path = "drain.rs"]
mod drain;
#[path = "frame_reader.rs"]
mod frame_reader;
#[path = "io.rs"]
mod io_helpers;
#[path = "jobs.lifecycle.rs"]
mod job_lifecycle;
#[path = "jobs.rs"]
mod jobs;
#[path = "search.rs"]
mod search;
#[cfg(unix)]
#[path = "signals.rs"]
mod signals;
#[path = "subscription.rs"]
mod subscription;
use io_helpers::*;
use jobs::{spawn_process_job, spawn_pty_job};
#[path = "bootstrap.rs"]
mod bootstrap;
#[path = "connection.rs"]
mod connection;
#[path = "connection.lifecycle.rs"]
mod connection_lifecycle;
#[cfg(unix)]
#[path = "daemonize.rs"]
pub(super) mod daemonize;
#[path = "host_runtime.rs"]
mod host_runtime;
#[path = "policy_loop.rs"]
mod policy_loop;
#[path = "snapshot_worker.rs"]
mod snapshot_worker;
#[cfg(test)]
#[path = "test_hooks.rs"]
mod test_hooks;
#[cfg(unix)]
#[path = "upgrade.rs"]
pub(super) mod upgrade;
pub use bootstrap::{run_supervisor, run_supervisor_with};
pub use policy_loop::SupervisorOptions;
/// Shared supervisor state handed to every connection.
#[derive(Clone)]
struct Shared {
    sessions: Arc<Mutex<AgentSession>>,
    subscribers: Subscribers,
    watch_subscribers: Subscribers,
    watchers: Arc<WorkspaceWatchRegistry>,
    /// The terminal-host runtime; `None` keeps a session without lifecycle exactly as before.
    runtime: Option<Arc<host_runtime::HostRuntime>>,
}

struct Connection<'a> {
    writer: Writer,
    handshake: frame_reader::HandshakePermit,
    searches: &'a mut crate::search::SearchWorkers,
    #[cfg(unix)]
    transfers: &'a mut TransferWorkers,
    runtime: Option<&'a Arc<host_runtime::HostRuntime>>,
}

fn serve_connection(
    stream: Stream,
    shared: Shared,
    writer: Writer,
    handshake: frame_reader::HandshakePermit,
) -> io::Result<()> {
    let Shared {
        sessions,
        subscribers,
        watch_subscribers,
        watchers,
        runtime,
    } = shared;
    let mut subscriptions = HashSet::new();
    let mut searches = search::workers(&sessions)?;
    #[cfg(unix)]
    let mut transfers = TransferWorkers::default();
    let result = connection::serve_connection_loop(
        stream,
        sessions,
        Arc::clone(&subscribers),
        &watch_subscribers,
        &watchers,
        &mut subscriptions,
        Connection {
            writer: Arc::clone(&writer),
            handshake,
            searches: &mut searches,
            #[cfg(unix)]
            transfers: &mut transfers,
            runtime: runtime.as_ref(),
        },
    );
    if let Some(runtime) = &runtime {
        runtime.remove_owner(&writer);
    }
    searches.cancel_and_join();
    #[cfg(unix)]
    transfers.cancel_and_join();
    for subscription_id in subscriptions {
        watchers.unsubscribe(&subscription_id);
        remove_all_subscribers(&watch_subscribers, &subscription_id);
    }
    remove_connection(&subscribers, &writer)?;
    remove_connection(&watch_subscribers, &writer)?;
    let drain = if result.is_ok() {
        writer.drain()
    } else {
        Ok(())
    };
    writer.join()?;
    result.and(drain)
}

#[path = "proxy.rs"]
mod proxy;
#[cfg(target_os = "linux")]
pub(crate) use proxy::forward_authenticated_proxy;

pub use proxy::run_proxy;

#[path = "prepare.rs"]
mod prepare;

pub use prepare::{SupervisorPreparation, prepare_supervisor};

#[cfg(all(test, unix))]
#[path = "reliability.tests.rs"]
mod reliability_tests;
