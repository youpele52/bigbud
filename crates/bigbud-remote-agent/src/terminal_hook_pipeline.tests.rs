use super::{input, terminal_hook_claude::normalize, terminal_hook_correlation::Correlation};
use bigbud_remote_agent::terminal_hook_owner::HookOwner;
use bigbud_terminal::hooks::{Status, frame::Frame, ingress::send};
use std::fs::{self, DirBuilder};
use std::io::{self, Write};
use std::net::Shutdown;
use std::os::unix::{fs::DirBuilderExt, net::UnixStream};
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct FixtureDirectory(PathBuf);

impl Drop for FixtureDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

#[test]
fn synthetic_callback_reaches_owner_and_duplicate_does_not_replay() {
    let result = exercise();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise() -> io::Result<()> {
    let dir = std::env::temp_dir().join(format!("bb-hook-chain-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&dir)?;
    let dir = FixtureDirectory(dir);
    let socket = dir.0.join("s");
    let mut owner = HookOwner::bind(&socket)?;
    let credential = owner.register(1, 2, false)?;
    let token = credential.capability_hex();
    let mut correlation = Correlation::default();
    let stop = br#"{"hook_event_name":"Stop","session_id":"synthetic","prompt_id":"turn","last_assistant_message":"discard me"}"#;
    let steps: [(&[u8], Status); 3] = [
        (br#"{"hook_event_name":"SessionStart","session_id":"synthetic"}"#, Status::Idle),
        (br#"{"hook_event_name":"UserPromptSubmit","session_id":"synthetic","prompt_id":"turn"}"#, Status::Working),
        (stop, Status::Finished),
    ];
    for (payload, expected) in steps {
        let fact = decode_callback(payload, &mut correlation)?
            .ok_or_else(|| io::Error::other("missing normalized fact"))?;
        require(
            send(&socket, &token, Frame { launch: 2, fact })?,
            "fact rejected",
        )?;
        let Some((1, 2, update)) = owner.next_update()? else {
            return Err(io::Error::other("missing owner update"));
        };
        require(update.snapshot.status == expected, "wrong status")?;
        require(
            update.completed_turn == (expected == Status::Finished).then_some(1),
            "wrong live completion edge",
        )?;
    }
    require(
        decode_callback(stop, &mut correlation)?.is_none(),
        "duplicate callback was accepted",
    )?;
    require(owner.next_update()?.is_none(), "completion replayed")?;
    require(
        correlation.session_id() == Some("synthetic"),
        "wrong correlated session",
    )?;
    require(
        owner
            .snapshot(1)
            .is_some_and(|(_, snapshot)| snapshot.status == Status::Finished),
        "snapshot lost finished status",
    )
}

fn decode_callback(
    payload: &[u8],
    correlation: &mut Correlation,
) -> io::Result<Option<bigbud_terminal::hooks::Fact>> {
    let (reader, mut writer) = UnixStream::pair()?;
    writer.write_all(payload)?;
    writer.shutdown(Shutdown::Write)?;
    let bytes = input::read(reader, Instant::now() + Duration::from_secs(1))?;
    Ok(normalize(&bytes)
        .and_then(|event| correlation.accept(event))
        .map(Into::into))
}

fn require(condition: bool, message: &'static str) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(io::Error::other(message))
    }
}
