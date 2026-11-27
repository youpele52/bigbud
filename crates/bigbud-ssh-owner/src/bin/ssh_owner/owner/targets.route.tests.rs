//! U27 hop binding: hops are aliases in the owner's own config scope, named
//! hosts are resolved by the owner, and no two legs share an endpoint.

use super::{Descriptor, HostResolver, TargetAuthority};
use crate::v1::{self, ErrorCode, TargetAuthMode, TargetKind};
use std::{
    fs,
    net::{IpAddr, Ipv4Addr},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

static NEXT: AtomicU64 = AtomicU64::new(0);
const NAMED: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 10));

struct Fixed;

impl HostResolver for Fixed {
    fn resolve(&self, _name: &str, _port: u16) -> Option<IpAddr> {
        Some(NAMED)
    }
}

struct Home(PathBuf);

impl Home {
    fn new(inner_host: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "bigbud-target-route-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::DirBuilder::new().mode(0o755).create(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join(".ssh"))
            .unwrap();
        let write = |name: &str, text: &str, mode: u32| {
            let path = root.join(".ssh").join(name);
            fs::write(&path, text).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        };
        let ssh = root.join(".ssh");
        let (key, trust) = (ssh.join("id_route"), ssh.join("known_hosts"));
        let common = format!(
            "  User dev\n  IdentityFile {}\n  UserKnownHostsFile {}\n",
            key.display(),
            trust.display()
        );
        write(
            "config",
            &format!(
                "Host target\n  HostName dest.example.test\n  Port 2200\n  ProxyJump edge,inner\n{common}\
                 Host edge\n  HostName edge.example.test\n{common}\
                 Host inner\n  HostName {inner_host}\n  Port 2222\n{common}\
                 Host direct\n  HostName 10.9.0.9\n{common}"
            ),
            0o600,
        );
        write("id_route", "synthetic key", 0o600);
        write("known_hosts", "", 0o600);
        Self(root)
    }

    fn authority(&self) -> TargetAuthority {
        let ssh = self.0.join(".ssh");
        TargetAuthority::new(
            ssh.join("id_route"),
            ssh.join("known_hosts"),
            None,
            Some(ssh.join("config")),
            None,
        )
        .with_resolver(Arc::new(Fixed))
    }

    fn descriptor(&self, alias: &str, host: &str, port: u32) -> Descriptor {
        let ssh = self.0.join(".ssh");
        Descriptor::parse(&v1::TargetDescriptor {
            target_id: alias.into(),
            kind: TargetKind::Alias as i32,
            host: host.into(),
            port,
            user: "dev".into(),
            auth_mode: TargetAuthMode::Key as i32,
            identity_reference: ssh.join("id_route").to_str().unwrap().into(),
            host_key_alias: String::new(),
            trust_reference: ssh.join("known_hosts").to_str().unwrap().into(),
            generation: Vec::new(),
        })
        .unwrap()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn binds_named_and_literal_hops_in_route_order() {
    let home = Home::new("10.9.0.8");
    let authority = home.authority();
    let descriptor = home.descriptor("target", "dest.example.test", 2200);
    let destination = authority.bind(&descriptor).unwrap();
    let hops = authority.bind_hops(&descriptor, &destination).unwrap();
    let legs = hops
        .iter()
        .map(|(hop, _)| {
            (
                hop.host,
                hop.port,
                hop.alias_config.as_ref().map(|(_, alias)| alias.as_str()),
                hop.host_identity.dns_name.as_deref(),
                hop.workspace_root.is_none(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        legs,
        [
            (NAMED, 22, Some("edge"), Some("edge.example.test"), true),
            (
                IpAddr::V4(Ipv4Addr::new(10, 9, 0, 8)),
                2222,
                Some("inner"),
                None,
                true
            ),
        ]
    );
    let direct = home.descriptor("direct", "10.9.0.9", 22);
    let config = authority.bind(&direct).unwrap();
    assert!(authority.bind_hops(&direct, &config).unwrap().is_empty());
}

#[test]
fn refuses_two_legs_resolving_to_one_endpoint() {
    // `inner` resolves to the same address and port as the destination.
    let home = Home::new("other.example.test\n  Port 2200");
    let authority = home.authority();
    let descriptor = home.descriptor("target", "dest.example.test", 2200);
    let destination = authority.bind(&descriptor).unwrap();
    assert_eq!(
        authority.bind_hops(&descriptor, &destination).err(),
        Some(ErrorCode::ConfigUnsupported)
    );
}
