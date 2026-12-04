//! A password or passphrase target whose host key is not pinned answers
//! `trust_required` before `credential_required`: the user confirms the host
//! key first (the unlock itself reads the pin), then signs in.

use super::*;
use crate::transport::credential::CredentialMode;

fn list_code(transport: &Transport) -> ErrorCode {
    let mut slot = PosixMasterSlot::default();
    let root = std::env::temp_dir();
    let result = slot.open_and_list_production_folders(
        transport,
        GEN,
        None,
        Instant::now() + READY_LIMIT,
        &root,
    );
    // Refused before any spawn: no master is left behind.
    assert!(slot.master.is_none());
    match result {
        Ok(_) => panic!("refused before any spawn"),
        Err(code) => code,
    }
}

#[test]
fn an_unpinned_password_target_asks_for_trust_before_its_password() {
    let mut fixture = Fixture::new();
    fixture.transport.require_password_credential();
    fs::write(&fixture.transport.config.known_hosts, "").expect("empty trust store");
    assert_eq!(list_code(&fixture.transport), ErrorCode::TrustRequired);
}

#[test]
fn a_pinned_password_target_still_asks_for_its_password() {
    let mut fixture = Fixture::new();
    fixture.transport.require_password_credential();
    assert_eq!(list_code(&fixture.transport), ErrorCode::CredentialRequired);
}

/// Empties the fixture's trust store: its host key is not pinned.
fn unpin(transport: &Transport) {
    fs::write(&transport.config.known_hosts, "").expect("empty trust store");
}

/// A passphrase target: its identity is an encrypted (legacy PEM) key.
fn passphrase_fixture() -> Fixture {
    Fixture::prepared(|parent| {
        let identity = parent.join("identity");
        fs::write(
            &identity,
            "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n-----END RSA PRIVATE KEY-----\n",
        )
        .expect("encrypted identity");
        fs::set_permissions(&identity, fs::Permissions::from_mode(0o600)).expect("private key");
    })
}

/// A pinned password destination behind one jump hop, the hop pinned or not.
fn jump_fixture(hop_pinned: bool) -> Fixture {
    let mut fixture = Fixture::new();
    let hop_parent = fixture.parent().join("hop");
    fs::create_dir(&hop_parent).expect("hop directory");
    fs::set_permissions(&hop_parent, fs::Permissions::from_mode(0o700)).expect("private hop");
    let hop = fixture_transport(&hop_parent);
    if !hop_pinned {
        unpin(&hop);
    }
    fixture.transport.attach_jump_hops(vec![hop]);
    fixture.transport.require_password_credential();
    fixture
}

#[test]
fn an_unpinned_jump_hop_asks_for_trust_before_the_password() {
    // The destination itself is pinned: the hop's missing pin decides.
    assert_eq!(
        list_code(&jump_fixture(false).transport),
        ErrorCode::TrustRequired
    );
    assert_eq!(
        list_code(&jump_fixture(true).transport),
        ErrorCode::CredentialRequired
    );
}

#[test]
fn every_lane_of_a_locked_target_asks_for_trust_before_the_password() {
    // Terminals, Git, providers and shells ride the unlocked master: without
    // it they are refused in the same order as the picker.
    for (hop_pinned, code) in [
        (false, ErrorCode::TrustRequired),
        (true, ErrorCode::CredentialRequired),
    ] {
        let fixture = jump_fixture(hop_pinned);
        let pin = fixture.transport.pin().expect("pin read").expect("pin");
        assert_eq!(fixture.transport.credential_route(&pin), Err(code));
    }
}

#[test]
fn a_passphrase_target_asks_for_trust_first_then_its_passphrase() {
    let fixture = passphrase_fixture();
    assert_eq!(
        fixture.transport.credential_mode(),
        CredentialMode::KeyPassphrase
    );
    assert_eq!(list_code(&fixture.transport), ErrorCode::CredentialRequired);
    unpin(&fixture.transport);
    assert_eq!(list_code(&fixture.transport), ErrorCode::TrustRequired);
}

#[test]
fn an_unreadable_trust_store_still_asks_for_the_password() {
    let mut fixture = Fixture::new();
    fixture.transport.require_password_credential();
    // A group-writable store cannot be read: the master's own pin read reports it later.
    fs::set_permissions(
        &fixture.transport.config.known_hosts,
        fs::Permissions::from_mode(0o664),
    )
    .expect("writable store");
    assert!(fixture.transport.pin().is_err());
    assert_eq!(list_code(&fixture.transport), ErrorCode::CredentialRequired);
}

#[test]
fn an_unlocked_master_is_used_even_when_the_pin_is_gone() {
    let mut fixture = Fixture::new();
    fixture.transport.require_password_credential();
    let key = fixture.transport.pin().expect("pin read").expect("pin").key;
    fixture
        .transport
        .credential_mux()
        .publish(fixture.parent().join("master.sock"), key);
    unpin(&fixture.transport);
    // The unlocked master's own checks decide; the order check never intervenes.
    assert_eq!(fixture.transport.require_credential_master(), Ok(()));
}
