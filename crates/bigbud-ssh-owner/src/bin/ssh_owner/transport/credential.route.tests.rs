//! Which SSH commands ride a target's verified master (item: key targets used to
//! dial and authenticate once per command, even with a master open).

use super::super::{Transport, TransportConfig, trust_store};
use crate::v1::ErrorCode;
use std::{
    fs,
    net::Ipv4Addr,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

const PIN: &[u8] = b"[127.0.0.1]:2200 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n";
const OTHER: &[u8] = b"[127.0.0.1]:2200 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB\n";
static NEXT: AtomicU64 = AtomicU64::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "bigbud-mux-route-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let fixture = Self(root);
        fixture.file("identity", b"unused fixture data");
        fixture.file("known_hosts", PIN);
        fixture.file("other_known_hosts", OTHER);
        fixture
    }

    fn file(&self, name: &str, bytes: &[u8]) {
        use std::io::Write;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(self.0.join(name))
            .unwrap()
            .write_all(bytes)
            .unwrap();
    }

    fn transport(&self) -> Transport {
        Transport::new(TransportConfig {
            ssh: self.0.join("unused-ssh"),
            keyscan: self.0.join("unused-keyscan"),
            host: Ipv4Addr::LOCALHOST.into(),
            port: 2200,
            user: "fixture".into(),
            identity: self.0.join("identity"),
            known_hosts: self.0.join("known_hosts"),
            alias_config: None,
            system_config: None,
            workspace_root: None,
            dev_interactive_terminal: false,
            host_identity: Default::default(),
        })
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _removed = fs::remove_dir_all(&self.0);
    }
}

fn proxy(transport: &Transport) -> String {
    let pinned = transport.pinned_ssh("-T").unwrap();
    let args: Vec<_> = pinned
        .command
        .get_args()
        .filter_map(|arg| arg.to_str().map(str::to_owned))
        .collect();
    args.into_iter()
        .find(|arg| arg.starts_with("ProxyCommand="))
        .unwrap()
}

fn control_path(transport: &Transport) -> String {
    let pinned = transport.pinned_ssh("-T").unwrap();
    let path = pinned
        .command
        .get_args()
        .filter_map(|arg| arg.to_str())
        .find_map(|arg| arg.strip_prefix("ControlPath="))
        .unwrap()
        .to_owned();
    assert_eq!(pinned.rides_master(), path != "none");
    path
}

#[test]
fn a_key_target_rides_its_master_only_for_the_pin_that_master_verified() {
    let fixture = Fixture::new();
    let transport = fixture.transport();
    let socket = fixture.0.join("bbcm-key/s");
    // No master yet: the command dials and authenticates on its own.
    assert_eq!(control_path(&transport), "none");

    let pin = transport.pin().unwrap().unwrap();
    transport
        .credential_mux()
        .publish(socket.clone(), pin.key.clone());
    assert_eq!(control_path(&transport), socket.to_str().unwrap());
    // A key target may fall back to its own (authenticated) connection.
    assert_eq!(proxy(&transport), "ProxyCommand=none");
    // A key master is never reported as a credential unlock route.
    assert_eq!(transport.credential_route(&pin), Ok(None));

    // A master that verified another host key never carries this command.
    let other = trust_store::read(&fixture.0.join("other_known_hosts"), "[127.0.0.1]:2200")
        .unwrap()
        .unwrap();
    transport
        .credential_mux()
        .publish(socket.clone(), other.key);
    assert_eq!(control_path(&transport), "none");

    // A master's own command (and a terminal's own connection) never multiplexes.
    transport.credential_mux().publish(socket, pin.key);
    let own = transport.pinned_master_ssh("-tt").unwrap();
    assert!(!own.rides_master());

    // A reaped master clears the route at once.
    transport.credential_mux().clear();
    assert_eq!(control_path(&transport), "none");
}

#[test]
fn a_password_target_still_needs_its_unlocked_master() {
    let fixture = Fixture::new();
    let mut transport = fixture.transport();
    transport.require_password_credential();
    assert!(matches!(
        transport.pinned_ssh("-T"),
        Err(ErrorCode::CredentialRequired)
    ));
    let socket = fixture.0.join("bbcm-password/s");
    let pin = transport.pin().unwrap().unwrap();
    transport
        .credential_mux()
        .publish(socket.clone(), pin.key.clone());
    assert_eq!(control_path(&transport), socket.to_str().unwrap());
    assert!(transport.terminal_shares_master());
    // A refused or lost mux session never dials sshd: its fallback fails locally.
    assert_eq!(proxy(&transport), "ProxyCommand=/usr/bin/false");
    // An unlocked master that verified another host key never carries a command.
    let other = trust_store::read(&fixture.0.join("other_known_hosts"), "[127.0.0.1]:2200")
        .unwrap()
        .unwrap();
    transport.credential_mux().publish(socket, other.key);
    assert!(matches!(
        transport.pinned_ssh("-T"),
        Err(ErrorCode::CredentialRequired)
    ));
}

#[test]
fn a_key_target_waits_for_its_starting_master_instead_of_dialling_on_its_own() {
    use std::time::{Duration, Instant};
    let fixture = Fixture::new();
    let transport = fixture.transport();
    let mux = transport.credential_mux();
    // Spawned, not yet verified: every other command is told to ask again shortly.
    mux.mark_starting(Instant::now() + Duration::from_secs(10));
    assert!(matches!(
        transport.pinned_ssh("-T"),
        Err(ErrorCode::TargetConnecting)
    ));
    // The master's own command still dials (it is the start).
    assert!(!transport.pinned_master_ssh("-tt").unwrap().rides_master());
    // Verified and published: commands ride it.
    let socket = fixture.0.join("bbcm-key/s");
    let pin = transport.pin().unwrap().unwrap();
    mux.publish(socket.clone(), pin.key.clone());
    assert_eq!(control_path(&transport), socket.to_str().unwrap());
    // A start that failed or was reaped leaves the plain direct dial.
    mux.clear();
    mux.mark_starting(Instant::now() + Duration::from_secs(10));
    mux.clear_starting();
    assert_eq!(control_path(&transport), "none");
    // A start past its own bound never holds commands.
    mux.mark_starting(Instant::now());
    assert_eq!(control_path(&transport), "none");
}
