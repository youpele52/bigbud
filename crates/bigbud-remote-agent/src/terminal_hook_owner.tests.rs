use super::*;
use bigbud_terminal::hooks::{Fact, Status, frame::Frame};
use std::fs::{self, DirBuilder};
use std::io::{Read, Write};
use std::os::unix::{fs::DirBuilderExt, net::UnixStream};
use std::time::Duration;

#[test]
fn authenticated_fake_provider_flows_through_owner_and_survives_replacement() {
    let result = exercise();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise() -> io::Result<()> {
    let dir = std::env::temp_dir().join(format!("bb-owner-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&dir)?;
    struct Cleanup<'a>(&'a Path);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = fs::remove_dir(self.0);
        }
    }
    let _cleanup = Cleanup(&dir);
    let socket = dir.join("hook.sock");
    let mut owner = HookOwner::bind(&socket)?;
    let old = owner.register(1, 2, true)?;
    submit(&socket, &old, Fact::Completed { turn: 1 })?;
    let current = owner.register(1, 3, true)?;
    submit(&socket, &current, Fact::Completed { turn: 1 })?;
    submit(&socket, &current, Fact::Completed { turn: 1 })?;
    let Some((1, 3, update)) = owner.next_update()? else {
        return Err(io::Error::other("missing completion for current launch"));
    };
    if update.completed_turn != Some(1)
        || owner.next_update()?.is_some()
        || owner.snapshot(1).map(|(_, snapshot)| snapshot.status) != Some(Status::Finished)
    {
        return Err(io::Error::other("unexpected live or recovered status"));
    }
    owner.revoke(1, 2);
    if owner.snapshot(1).is_none() {
        return Err(io::Error::other("stale revocation removed current launch"));
    }
    owner.revoke(1, 3);
    if owner.snapshot(1).is_some() {
        return Err(io::Error::other("current launch survived revocation"));
    }
    Ok(())
}

fn submit(socket: &Path, credential: &LaunchCredential, fact: Fact) -> io::Result<()> {
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    stream.set_write_timeout(Some(Duration::from_secs(1)))?;
    let token = credential.capability_hex();
    for pair in token.as_bytes().chunks_exact(2) {
        let byte = std::str::from_utf8(pair)
            .ok()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok())
            .ok_or_else(|| io::Error::other("invalid fixture token"))?;
        stream.write_all(&[byte])?;
    }
    Frame {
        launch: credential.launch(),
        fact,
    }
    .write_to(&mut stream)?;
    stream.shutdown(std::net::Shutdown::Write)?;
    let mut result = [0];
    stream.read_exact(&mut result)?;
    if result != [1] {
        return Err(io::Error::other("fixture fact rejected"));
    }
    Ok(())
}
