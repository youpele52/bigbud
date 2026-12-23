//! Explicit provider hook subprocess: normalize before crossing the owner IPC boundary.
use super::terminal_hook_claude::Event;
use bigbud_terminal::hooks::local_socket::LocalStream;
use std::io;
use std::path::Path;
use std::time::Instant;
/// Where one callback invocation reads its single provider payload from.
pub enum Source {
    ClaudeHook,
    CodexHook,
    /// Codex passes the notification as the final argv value, not on stdin.
    CodexNotify(std::ffi::OsString),
    /// Copilot payloads lack a reliable event name, so the registered command fixes it.
    CopilotHook(String),
    /// A minimal fact from bigbud's own OpenCode plugin.
    OpencodePlugin,
    OmpExtension,
}

pub(super) fn run_callback(source: Source) -> io::Result<()> {
    let _ = run_callback_inner(source);
    // Failure is observation-only: return success, write no stdout, and preserve terminal input.
    Ok(())
}

fn read_event(source: Source, deadline: Instant) -> io::Result<Option<Event>> {
    Ok(match source {
        Source::ClaudeHook => {
            super::terminal_hook_claude::normalize(&super::input::read(std::io::stdin(), deadline)?)
        }
        Source::CodexHook => super::terminal_hook_codex::normalize_hook(&super::input::read(
            std::io::stdin(),
            deadline,
        )?),
        Source::CopilotHook(event) => super::terminal_hook_copilot::normalize(
            &event,
            &super::input::read(std::io::stdin(), deadline)?,
        ),
        Source::OmpExtension => {
            super::omp::normalize(&super::input::read(std::io::stdin(), deadline)?)
        }
        Source::OpencodePlugin => super::terminal_hook_opencode::normalize(&super::input::read(
            std::io::stdin(),
            deadline,
        )?),
        Source::CodexNotify(argument) => {
            super::terminal_hook_codex::normalize_notify(argument.as_encoded_bytes())
        }
    })
}

fn run_callback_inner(source: Source) -> io::Result<()> {
    let deadline = Instant::now() + super::callback::INPUT_BUDGET;
    let Some(event) = read_event(source, deadline)? else {
        return Ok(());
    };
    let socket = std::env::var_os("BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET")
        .ok_or_else(super::callback::invalid)?;
    let token = std::env::var("BIGBUD_TERMINAL_HOOK_TOKEN").map_err(io::Error::other)?;
    let pane = coordinate("BIGBUD_TERMINAL_HOOK_PANE")?;
    let launch = coordinate("BIGBUD_TERMINAL_HOOK_LAUNCH")?;
    let event = super::callback_event::encode_event(&event)?;
    send_callback(Path::new(&socket), &token, pane, launch, &event, deadline)
}

fn send_callback(
    path: &Path,
    token: &str,
    pane: u64,
    launch: u64,
    event: &[u8],
    deadline: Instant,
) -> io::Result<()> {
    let token = super::callback::decode_token(token)?;
    let mut stream = LocalStream::connect(path, deadline)?;
    let mut request = Vec::with_capacity(super::callback::HEADER_BYTES + event.len());
    request.extend_from_slice(&token);
    request.extend_from_slice(&pane.to_be_bytes());
    request.extend_from_slice(&launch.to_be_bytes());
    request.extend_from_slice(
        &u16::try_from(event.len())
            .map_err(|_| super::callback::invalid())?
            .to_be_bytes(),
    );
    request.extend_from_slice(event);
    stream.write_all_before(&request, deadline)?;
    stream.shutdown_write()?;
    let mut response = [0];
    stream.read_exact_before(&mut response, deadline)?;
    if response == [1] {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}

fn coordinate(key: &str) -> io::Result<u64> {
    std::env::var(key)
        .map_err(io::Error::other)?
        .parse()
        .map_err(|_| super::callback::invalid())
}
