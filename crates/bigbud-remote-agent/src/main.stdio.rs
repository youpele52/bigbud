use std::collections::HashSet;
use std::io::{self, BufReader, BufWriter, Write};
use std::sync::{Arc, Mutex};

use bigbud_protocol::{DEFAULT_MAX_FRAME_BYTES, read_frame, write_frame};
use bigbud_remote_agent::{
    AgentSession, protocol_error_frame, search::SearchWorkers, workspace_watch_event_frame,
};
use bigbud_workspace_watch::WorkspaceWatchRegistry;

#[cfg(unix)]
use bigbud_remote_agent::pty::CleanupOwner;

pub(super) fn run_stdio(mut session: AgentSession) -> io::Result<()> {
    session.enable_dedicated_scoped_files();
    #[cfg(unix)]
    let _cleanup = CleanupOwner::start()?;
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let writer = Arc::new(Mutex::new(BufWriter::new(io::stdout())));
    let watch_writer = Arc::clone(&writer);
    let watchers = WorkspaceWatchRegistry::new(move |event| {
        let _ = write_stdio_responses(&watch_writer, vec![workspace_watch_event_frame(event)]);
    });
    let mut watch_subscriptions = HashSet::new();
    let mut searches = SearchWorkers::new(session.search_registry().clone());
    let mut os_index_searches = SearchWorkers::new(session.os_index_registry().clone());
    #[cfg(unix)]
    let mut transfer_workers = bigbud_remote_agent::transfer::TransferWorkers::default();
    loop {
        let frame = match read_frame(&mut reader, DEFAULT_MAX_FRAME_BYTES) {
            Ok(Some(frame)) => frame,
            Ok(None) => return Ok(()),
            Err(error) => {
                eprintln!("bigbud remote agent protocol error: {error}");
                return Err(io::Error::new(io::ErrorKind::InvalidData, error));
            }
        };

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferCredit(request)) =
            frame.payload.clone()
        {
            if let Err(error) = session.accept_transfer_credit(*request) {
                write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?;
            }
            continue;
        }

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferManifest(message)) =
            frame.payload.clone()
        {
            let responses = session
                .handle_transfer_manifest(*message)
                .unwrap_or_else(|error| vec![protocol_error_frame(&error)]);
            write_stdio_responses(&writer, responses)?;
            continue;
        }

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferDelta(message)) =
            frame.payload.clone()
        {
            let responses = session
                .handle_transfer_delta(*message)
                .unwrap_or_else(|error| vec![protocol_error_frame(&error)]);
            write_stdio_responses(&writer, responses)?;
            continue;
        }

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferSignature(request)) =
            frame.payload.clone()
        {
            match session.handle_transfer_signature(*request) {
                Err(error) => write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?,
                Ok(bigbud_remote_agent::TransferFilePreparation::Respond(response)) => {
                    write_stdio_responses(&writer, vec![*response])?;
                }
                Ok(bigbud_remote_agent::TransferFilePreparation::Waiting) => {}
                Ok(bigbud_remote_agent::TransferFilePreparation::Stream(prepared)) => {
                    let transfer_id = prepared.transfer_id();
                    let index = prepared.index();
                    let flow = prepared.flow();
                    let stream_writer = Arc::clone(&writer);
                    transfer_workers.spawn(transfer_id, index, flow, move |cancelled| {
                        if let Err(error) = prepared.execute(&cancelled, &mut |frame| {
                            write_stdio_responses(&stream_writer, vec![frame]).is_ok()
                        }) {
                            eprintln!("bigbud transfer stream failed: {error}");
                        }
                    })?;
                }
            }
            continue;
        }

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferFileRequest(request)) =
            frame.payload.clone()
        {
            match session.prepare_transfer_file(*request) {
                Err(error) => write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?,
                Ok(bigbud_remote_agent::TransferFilePreparation::Respond(response)) => {
                    write_stdio_responses(&writer, vec![*response])?;
                }
                Ok(bigbud_remote_agent::TransferFilePreparation::Waiting) => {}
                Ok(bigbud_remote_agent::TransferFilePreparation::Stream(prepared)) => {
                    let transfer_id = prepared.transfer_id();
                    let index = prepared.index();
                    let flow = prepared.flow();
                    let stream_writer = Arc::clone(&writer);
                    transfer_workers.spawn(transfer_id, index, flow, move |cancelled| {
                        if let Err(error) = prepared.execute(&cancelled, &mut |frame| {
                            write_stdio_responses(&stream_writer, vec![frame]).is_ok()
                        }) {
                            eprintln!("bigbud transfer stream failed: {error}");
                        }
                    })?;
                }
            }
            continue;
        }

        #[cfg(unix)]
        if let Some(bigbud_protocol::v1::frame::Payload::TransferOpenRequest(request)) =
            frame.payload.clone()
        {
            match session.prepare_transfer_open(*request) {
                Err(error) => write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?,
                Ok(bigbud_remote_agent::TransferOpenPreparation::Respond(response)) => {
                    write_stdio_responses(&writer, vec![response])?;
                }
                Ok(bigbud_remote_agent::TransferOpenPreparation::Start(prepared)) => {
                    let transfer_id = prepared.transfer_id();
                    match prepared.execute(&mut |response| {
                        write_stdio_responses(&writer, vec![response]).is_ok()
                    }) {
                        Ok(completion) => session.complete_transfer_open(completion),
                        Err(error) => {
                            session.abandon_transfer_open(transfer_id);
                            write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?;
                        }
                    }
                }
            }
            continue;
        }

        let responses = match frame.payload.clone() {
            Some(bigbud_protocol::v1::frame::Payload::WorkspaceWatchStartRequest(request)) => {
                session
                    .prepare_workspace_watch_start(request)
                    .map(|prepared| {
                        let response = prepared.register(&watchers);
                        if let Some(
                            bigbud_protocol::v1::frame::Payload::WorkspaceWatchStartResponse(
                                started,
                            ),
                        ) = &response.payload
                            && started.accepted
                        {
                            watch_subscriptions.insert(started.subscription_id.clone());
                        }
                        vec![response]
                    })
            }
            Some(bigbud_protocol::v1::frame::Payload::WorkspaceWatchStopRequest(request)) => {
                let subscription_id = request.subscription_id.clone();
                let stopped = watchers.unsubscribe(&subscription_id);
                watch_subscriptions.remove(&subscription_id);
                session
                    .workspace_watch_stop_response(request, stopped)
                    .map(|response| vec![response])
            }
            Some(bigbud_protocol::v1::frame::Payload::ProcessRequest(request)) => {
                session.handle_process_request(request)
            }
            Some(bigbud_protocol::v1::frame::Payload::WorkspaceSearchRequest(request)) => {
                match session.prepare_workspace_search(request) {
                    Ok(prepared) => {
                        let search_writer = Arc::clone(&writer);
                        let operation_id = prepared.operation_id().to_owned();
                        searches.spawn(operation_id, move || {
                            prepared.execute(&mut |frame| {
                                write_stdio_responses(&search_writer, vec![frame]).is_ok()
                            });
                        })?;
                        Ok(Vec::new())
                    }
                    Err(refusal) => Ok(vec![*refusal]),
                }
            }
            Some(bigbud_protocol::v1::frame::Payload::OsIndexSearchRequest(request)) => {
                match session.prepare_os_index_search(request) {
                    Ok(prepared) => {
                        let search_writer = Arc::clone(&writer);
                        let operation_id = prepared.operation_id().to_owned();
                        os_index_searches.spawn(operation_id, move || {
                            prepared.execute(&mut |frame| {
                                write_stdio_responses(&search_writer, vec![frame]).is_ok()
                            });
                        })?;
                        Ok(Vec::new())
                    }
                    Err(refusal) => Ok(vec![*refusal]),
                }
            }
            Some(bigbud_protocol::v1::frame::Payload::ProcessAttachRequest(request)) => {
                session.handle_process_attach(request)
            }
            _ => session.handle(frame).map(|response| vec![response]),
        };
        match responses {
            Ok(responses) => write_stdio_responses(&writer, responses)?,
            Err(error) => write_stdio_responses(&writer, vec![protocol_error_frame(&error)])?,
        }
    }
}

fn write_stdio_responses(
    writer: &Arc<Mutex<BufWriter<io::Stdout>>>,
    responses: Vec<bigbud_protocol::v1::Frame>,
) -> io::Result<()> {
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("agent writer lock was poisoned"))?;
    for response in responses {
        write_frame(&mut *writer, &response, DEFAULT_MAX_FRAME_BYTES)
            .map_err(|error| io::Error::new(io::ErrorKind::BrokenPipe, error))?;
    }
    writer.flush()
}
