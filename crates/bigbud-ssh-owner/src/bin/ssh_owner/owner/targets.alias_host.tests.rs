//! A target named by a declared ssh_config alias dials the alias's `HostName`.
//!
//! The workspace dialog saves an SSH-config host as a structured id whose host is the alias.
//! The server must send that as an alias descriptor (key, password or agent mode); a
//! structured descriptor would make the owner look up the alias name itself in DNS.

use super::{Descriptor, HostResolver, TargetAuthority};
use crate::v1::{self, ErrorCode, TargetAuthMode, TargetKind};
use std::{
    fs,
    io::Write,
    net::{IpAddr, Ipv4Addr},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

static NEXT: AtomicU64 = AtomicU64::new(0);
const HOST_NAME: &str = "box.example.internal";
const ADDRESS: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 21));

/// Answers only for the alias's `HostName`, as system DNS does for a config-only alias.
struct NamesOnly(Mutex<Vec<String>>);

impl HostResolver for NamesOnly {
    fn resolve(&self, name: &str, _port: u16) -> Option<IpAddr> {
        self.0.lock().unwrap().push(name.to_owned());
        (name == HOST_NAME).then_some(ADDRESS)
    }
}

struct Files {
    root: PathBuf,
    identity: PathBuf,
    trust: PathBuf,
    config: PathBuf,
}

fn private(path: &Path, body: &[u8]) {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut file| file.write_all(body))
        .unwrap();
}

impl Files {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "bigbud-target-alias-host-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let (identity, trust) = (root.join("id_ed25519"), root.join("known_hosts"));
        private(&identity, b"synthetic identity for alias hosts");
        private(&trust, b"");
        let config = root.join("ssh-config");
        let body = format!(
            "Host box\n  HostName {HOST_NAME}\n  User tester\n  IdentityFile {}\n  \
             UserKnownHostsFile {}\n",
            identity.display(),
            trust.display()
        );
        private(&config, body.as_bytes());
        Self {
            root,
            identity,
            trust,
            config,
        }
    }

    fn authority(&self) -> (TargetAuthority, Arc<NamesOnly>) {
        let resolver = Arc::new(NamesOnly(Mutex::new(Vec::new())));
        let authority = TargetAuthority::new(
            self.identity.clone(),
            self.trust.clone(),
            None,
            Some(self.config.clone()),
            None,
        )
        .with_resolver(resolver.clone());
        (authority, resolver)
    }

    fn wire(&self, target: &str, kind: TargetKind, host: &str) -> v1::TargetDescriptor {
        v1::TargetDescriptor {
            target_id: target.into(),
            kind: kind as i32,
            host: host.into(),
            port: 22,
            user: "tester".into(),
            auth_mode: TargetAuthMode::Key as i32,
            identity_reference: self.identity.to_str().unwrap().into(),
            host_key_alias: String::new(),
            trust_reference: self.trust.to_str().unwrap().into(),
            generation: Vec::new(),
        }
    }
}

impl Drop for Files {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

const DIALOG_ID: &str = "ssh:host=box&auth=ssh-key&transport=direct-ssh";

#[test]
fn a_structured_descriptor_naming_the_alias_looks_the_alias_up_in_dns() {
    // The reported failure: the alias name is not a DNS name.
    let files = Files::new();
    let (authority, resolver) = files.authority();
    let wire = files.wire(DIALOG_ID, TargetKind::Structured, "box");
    let descriptor = Descriptor::parse(&wire).unwrap();
    assert_eq!(
        authority.bind(&descriptor).err(),
        Some(ErrorCode::TargetHostUnresolved)
    );
    assert_eq!(*resolver.0.lock().unwrap(), vec!["box".to_owned()]);
}

#[test]
fn key_and_password_alias_descriptors_dial_the_host_name_under_alias_policy() {
    let files = Files::new();
    let (authority, resolver) = files.authority();
    let key = Descriptor::parse(&files.wire("box", TargetKind::Alias, HOST_NAME)).unwrap();
    let bound = authority.bind(&key).unwrap();
    assert_eq!(bound.host, ADDRESS);
    assert_eq!(
        bound.alias_config,
        Some((files.config.clone(), "box".into()))
    );
    assert_eq!(bound.host_identity.dns_name.as_deref(), Some(HOST_NAME));
    // A password alias names no identity; the policy's own is bound, never offered.
    let password = Descriptor::parse(&v1::TargetDescriptor {
        auth_mode: TargetAuthMode::Password as i32,
        identity_reference: String::new(),
        ..files.wire("box", TargetKind::Alias, HOST_NAME)
    });
    if cfg!(windows) {
        assert_eq!(password.err(), Some(ErrorCode::WindowsPasswordUnsupported));
    } else {
        let bound = authority.bind(&password.unwrap()).unwrap();
        assert_eq!(
            (bound.host, bound.identity),
            (ADDRESS, files.identity.clone())
        );
    }
    assert!(
        resolver
            .0
            .lock()
            .unwrap()
            .iter()
            .all(|name| name == HOST_NAME)
    );
}

#[test]
fn explicit_overrides_bind_structured_and_never_through_the_alias() {
    let files = Files::new();
    let (authority, _) = files.authority();
    // Overrides arrive as a structured descriptor dialling the HostName: honoured as sent.
    let overridden = Descriptor::parse(&v1::TargetDescriptor {
        port: 2200,
        user: "root".into(),
        ..files.wire(
            "ssh:host=box&user=root&port=2200",
            TargetKind::Structured,
            HOST_NAME,
        )
    })
    .unwrap();
    let bound = authority.bind(&overridden).unwrap();
    assert_eq!((bound.port, bound.user.as_str()), (2200, "root"));
    assert_eq!(bound.alias_config, None);
    // An alias descriptor contradicting its policy is refused: the owner re-resolves exactly.
    for wire in [
        v1::TargetDescriptor {
            user: "root".into(),
            ..files.wire("box", TargetKind::Alias, HOST_NAME)
        },
        v1::TargetDescriptor {
            port: 2200,
            ..files.wire("box", TargetKind::Alias, HOST_NAME)
        },
        files.wire("box", TargetKind::Alias, "box"),
    ] {
        let descriptor = Descriptor::parse(&wire).unwrap();
        assert_eq!(
            authority.bind(&descriptor).err(),
            Some(ErrorCode::ConfigUnsupported)
        );
    }
}

#[test]
fn an_agent_mode_descriptor_is_an_alias_only() {
    let files = Files::new();
    let agent = |kind| v1::TargetDescriptor {
        auth_mode: TargetAuthMode::Agent as i32,
        identity_reference: String::new(),
        ..files.wire("box", kind, HOST_NAME)
    };
    assert!(Descriptor::parse(&agent(TargetKind::Alias)).is_ok());
    assert_eq!(
        Descriptor::parse(&agent(TargetKind::Structured)).err(),
        Some(ErrorCode::ConfigUnsupported)
    );
}
