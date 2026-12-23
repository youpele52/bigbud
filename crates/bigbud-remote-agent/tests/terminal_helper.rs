//! The optional helper must never reuse or alter a workspace agent's state.
#![cfg(unix)]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

#[path = "support/terminal_host.fixture.rs"]
mod fixture;

use fixture::{Client, Host, scratch};
use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Home(PathBuf);
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn command(home: &Path, mode: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"));
    cmd.arg(mode)
        .env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .current_dir(home)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

fn refuses(cmd: &mut Command) {
    let mut child = cmd.spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(!status.success());
            return;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("invalid helper invocation did not fail promptly");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn start(home: &Path) -> Host {
    let state = home.join(".bigbud-terminal");
    let socket = state.join("terminal.sock");
    let mut host = Host {
        child: command(home, "--terminal-server").spawn().unwrap(),
        state,
        socket,
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    while UnixStream::connect(&host.socket).is_err() {
        assert!(host.child.try_wait().unwrap().is_none());
        assert!(
            Instant::now() < deadline,
            "helper not accepting connections"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    host
}

#[test]
fn helper_isolated_from_full_supervisor_and_recovers_stale_socket() {
    let home = Home(scratch());
    // The full agent creates a paste directory beside its own state.
    let agent = Host::start(&home.0.join("agent/state"), &[]);
    let full = Client::connect(&agent, "full");
    assert!(
        full.hello
            .capabilities
            .iter()
            .any(|c| c.name == "workspace.files")
    );
    let root = home.0.join(".bigbud-terminal");
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, Permissions::from_mode(0o700)).unwrap();
    let socket = root.join("terminal.sock");
    drop(UnixListener::bind(&socket).unwrap());
    fs::set_permissions(&socket, Permissions::from_mode(0o700)).unwrap();
    let helper = start(&home.0);
    let client = Client::connect(&helper, "first");
    assert_ne!(client.hello.agent_epoch, full.hello.agent_epoch);
    assert!(
        client
            .hello
            .capabilities
            .iter()
            .all(|c| c.name.starts_with("terminal."))
    );
    assert!(!root.join("operations.journal").exists());
    assert!(!home.0.join("paste").exists());
    refuses(&mut command(&home.0, "--terminal-server"));
    assert_eq!(
        Client::connect(&helper, "second").hello.agent_epoch,
        client.hello.agent_epoch
    );
    assert_eq!(
        Client::connect(&agent, "again").hello.agent_epoch,
        full.hello.agent_epoch
    );
    let previous = client.hello.agent_epoch.clone();
    drop(client);
    drop(helper);
    let restarted = start(&home.0);
    assert_ne!(
        Client::connect(&restarted, "new").hello.agent_epoch,
        previous
    );
}

#[test]
fn helper_rejects_configuration_collisions_and_untrusted_state() {
    let home = Home(scratch());
    let root = home.0.join(".bigbud-terminal");
    refuses(&mut command(&home.0, "--terminal-proxy"));
    for mode in ["--terminal-server", "--terminal-proxy"] {
        refuses(command(&home.0, mode).arg("--local-desktop-host"));
        refuses(command(&home.0, mode).env("BIGBUD_AGENT_STATE_DIR", &home.0));
        refuses(command(&home.0, mode).env("HOME", "."));
    }
    assert!(!root.exists());
    let elsewhere = home.0.join("other");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, &root).unwrap();
    refuses(&mut command(&home.0, "--terminal-server"));
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
    fs::remove_file(&root).unwrap();
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, Permissions::from_mode(0o755)).unwrap();
    refuses(&mut command(&home.0, "--terminal-server"));
    fs::set_permissions(&root, Permissions::from_mode(0o700)).unwrap();
    let socket = root.join("terminal.sock");
    fs::write(&socket, "not a socket").unwrap();
    refuses(&mut command(&home.0, "--terminal-server"));
    refuses(&mut command(&home.0, "--terminal-proxy"));
    assert_eq!(fs::read_to_string(socket).unwrap(), "not a socket");
}
