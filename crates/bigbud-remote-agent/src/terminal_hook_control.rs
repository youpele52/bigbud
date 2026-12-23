//! Private parent/child control stream for the local Unix terminal owner.
use bigbud_remote_agent::terminal_hook_owner::HookOwner;
use bigbud_terminal::hooks::{Snapshot, Status};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::Path;

#[path = "terminal_hook_control.launch.rs"]
mod launch;

const MAX_COMMAND: usize = 4096;

pub(crate) fn run(
    socket: &Path,
    mut input: impl BufRead,
    mut output: impl Write,
) -> io::Result<()> {
    #[cfg(windows)]
    let _directory = bigbud_remote_agent::inspect_local::pin_private_directory(
        socket.parent().ok_or(io::ErrorKind::InvalidInput)?,
    )?;
    let mut owner = HookOwner::bind(socket)?;
    let mut listener: Option<launch::LaunchListener> = None;
    reply(&mut output, json!({"version": 1}))?;
    loop {
        let Some(line) = read_command(&mut input)? else {
            return Ok(());
        };
        let command: Value = serde_json::from_slice(&line).map_err(io::Error::other)?;
        let response = match command.get("op").and_then(Value::as_str) {
            Some("listenLaunch") if listener.is_none() => {
                let path = socket.with_extension("launch");
                listener = Some(launch::LaunchListener::bind(&path)?);
                json!({"socketPath": path})
            }
            Some("answerLaunch") => {
                let sent = listener.as_mut().is_some_and(|broker| {
                    number(&command, "requestId").is_ok_and(|id| {
                        command
                            .get("reply")
                            .is_some_and(|reply| broker.respond(id, reply))
                    })
                });
                json!({"sent":sent})
            }
            Some("poll") if listener.is_some() => {
                if let Some(request) = listener
                    .as_mut()
                    .ok_or(io::ErrorKind::InvalidInput)?
                    .poll()?
                {
                    request
                } else {
                    dispatch(&mut owner, command)?
                }
            }
            _ => dispatch(&mut owner, command)?,
        };
        reply(&mut output, response)?;
    }
}

fn read_command(input: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    loop {
        let bytes = input.fill_buf()?;
        if bytes.is_empty() {
            return if line.is_empty() {
                Ok(None)
            } else {
                Err(io::ErrorKind::UnexpectedEof.into())
            };
        }
        let newline = bytes.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(bytes.len(), |pos| pos + 1);
        if line.len() + take > MAX_COMMAND {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "terminal hook command too large",
            ));
        }
        let Some(chunk) = bytes.get(..take) else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        line.extend_from_slice(chunk);
        input.consume(take);
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}

fn reply(output: &mut impl Write, value: Value) -> io::Result<()> {
    serde_json::to_writer(&mut *output, &value).map_err(io::Error::other)?;
    output.write_all(b"\n")?;
    output.flush()
}

fn dispatch(owner: &mut HookOwner, command: Value) -> io::Result<Value> {
    let pane = || number(&command, "pane");
    let launch = || number(&command, "launch");
    match command.get("op").and_then(Value::as_str) {
        Some("register") => {
            let completion_only = command.get("completionOnly").and_then(Value::as_bool)
                .ok_or(io::ErrorKind::InvalidData)?;
            let pane = pane()?;
            let launch = launch()?;
            let provider_args = command
                .get("providerArgs")
                .map(|value| {
                    value
                        .as_array()
                        .ok_or(io::ErrorKind::InvalidData)?
                        .iter()
                        .map(|argument| {
                            argument
                                .as_str()
                                .map(std::ffi::OsString::from)
                                .ok_or(io::ErrorKind::InvalidData.into())
                        })
                        .collect::<io::Result<Vec<_>>>()
                })
                .transpose()?;
            let path = |key: &str| {
                command
                    .get(key)
                    .and_then(Value::as_str)
                    .map(std::path::PathBuf::from)
                    .filter(|path| path.is_absolute())
            };
            let launch_args = match (command.get("provider").and_then(Value::as_str), &provider_args) {
                (Some(provider @ ("ohMyPi" | "pi")), Some(args)) => owner.extension_launch_args(provider, args),
                (Some(provider), Some(args)) => std::env::current_exe().ok().and_then(|helper| {
                    bigbud_remote_agent::terminal_hook_owner::provider_launch_args(
                        provider,
                        &helper,
                        args,
                        path("codexHome").as_deref(),
                        path("cwd").as_deref(),
                    )
                }),
                (None, None) => None,
                _ => return Err(io::ErrorKind::InvalidData.into()),
            };
            let credential = match owner.register(pane, launch, completion_only) {
                Ok(credential) => credential,
                Err(_) => return Ok(json!({"refused": true})),
            };
            let capability = credential.capability_hex();
            let callback_socket = owner.callback_socket().to_string_lossy().into_owned();
            Ok(json!({
                "capability": capability,
                "callbackSocket": callback_socket,
                "hookEnvironment": {
                    "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET": callback_socket,
                    "BIGBUD_TERMINAL_HOOK_TOKEN": capability,
                    "BIGBUD_TERMINAL_HOOK_PANE": pane.to_string(),
                    "BIGBUD_TERMINAL_HOOK_LAUNCH": launch.to_string(),
                },
                "launchArgs": launch_args,
            }))
        }
        Some("revoke") => {
            let revoked = owner.revoke(pane()?, launch()?);
            Ok(json!({"revoked": revoked}))
        }
        Some("snapshot") => Ok(owner.snapshot(pane()?).map_or(Value::Null, |(launch, state)| {
            json!({"launch":launch.to_string(),"snapshot":snapshot(state)})
        })),
        Some("poll") => Ok(owner.next_update()?.map_or(Value::Null, |(pane, launch, update)| {
            let mut reply = json!({"pane":pane.to_string(),"launch":launch.to_string(),"snapshot":snapshot(update.snapshot),"completedTurn":update.completed_turn.map(|turn| turn.to_string())});
            if let Some(session) = update.completed_turn.and_then(|_| owner.claude_session_id(pane, launch))
                && let Some(fields) = reply.as_object_mut()
            {
                fields.insert("claudeSessionId".to_owned(), Value::String(session));
            }
            reply
        })),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

fn number(value: &Value, key: &str) -> io::Result<u64> {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .ok_or(io::ErrorKind::InvalidData.into())
}

fn snapshot(value: Snapshot) -> Value {
    let status = match value.status {
        Status::Unknown => "unknown",
        Status::Idle => "idle",
        Status::Working => "working",
        Status::NeedsApproval => "needs-approval",
        Status::NeedsInput => "needs-input",
        Status::Finished => "finished",
        Status::Error => "error",
    };
    json!({"revision":value.revision.to_string(),"status":status})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_input_is_bounded_and_requires_line_boundary() {
        assert!(matches!(read_command(&mut &b"{}\n"[..]), Ok(Some(line)) if line == b"{}\n"));
        assert!(
            matches!(read_command(&mut &b"{}"[..]), Err(error) if error.kind() == io::ErrorKind::UnexpectedEof)
        );
        assert!(
            matches!(read_command(&mut &[b' '; MAX_COMMAND + 1][..]), Err(error) if error.kind() == io::ErrorKind::InvalidData)
        );
    }
}
