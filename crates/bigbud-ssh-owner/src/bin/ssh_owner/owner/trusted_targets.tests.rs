use super::{MAX_TARGETS, list, read, record};
use crate::owner::{ErrorCode, Outcome};
use std::{fs, os::unix::fs::PermissionsExt};

struct State(std::path::PathBuf);

impl State {
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for State {
    fn drop(&mut self) {
        let _cleanup = fs::remove_dir_all(&self.0);
    }
}

fn state() -> State {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let index = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let root =
        std::env::temp_dir().join(format!("bb-trusted-targets-{}-{index}", std::process::id()));
    let _stale = fs::remove_dir_all(&root);
    fs::create_dir(&root).expect("state dir");
    State(root)
}

#[test]
fn records_verified_targets_once_and_lists_them_sorted() {
    let dir = state();
    record(dir.path(), "ssh:host=b.example&user=dev").unwrap();
    record(dir.path(), "ssh:alias-a").unwrap();
    record(dir.path(), "ssh:alias-a").unwrap();
    let Ok(Outcome::TrustedTargets(listed)) = list(Some(dir.path())) else {
        panic!("expected trusted targets");
    };
    assert_eq!(
        listed.target_ids,
        ["ssh:alias-a", "ssh:host=b.example&user=dev"]
    );
    let directory = dir.path().join("trusted-targets");
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&directory), 0o700);
    assert_eq!(mode(&directory.join("targets")), 0o600);
}

#[test]
fn an_empty_record_lists_nothing_and_refuses_without_state() {
    let dir = state();
    assert_eq!(read(dir.path()).unwrap(), Vec::<String>::new());
    assert!(matches!(list(None), Err(ErrorCode::OperationDenied)));
}

#[test]
fn refuses_invalid_ids_and_stays_bounded() {
    let dir = state();
    for bad in ["github.com", "ssh:", "ssh:a b", "ssh:a\nssh:b"] {
        assert!(matches!(
            record(dir.path(), bad),
            Err(ErrorCode::OperationDenied)
        ));
    }
    for index in 0..MAX_TARGETS + 3 {
        record(dir.path(), &format!("ssh:host-{index:04}")).unwrap();
    }
    assert_eq!(read(dir.path()).unwrap().len(), MAX_TARGETS);
}

#[test]
fn a_tampered_or_widened_record_is_refused() {
    let dir = state();
    record(dir.path(), "ssh:alias-a").unwrap();
    let file = dir.path().join("trusted-targets/targets");
    fs::write(&file, "github.com\n").unwrap();
    assert!(matches!(
        read(dir.path()),
        Err(ErrorCode::StorageUnavailable)
    ));
    fs::write(&file, "ssh:alias-a\n").unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(
        read(dir.path()),
        Err(ErrorCode::StorageUnavailable)
    ));
}

#[test]
fn production_lists_the_owner_record_without_a_target_or_storage() {
    use crate::owner::terminal::production_tests::support::Fixture;
    use crate::v1::{self, request::Operation};
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    let operation = Operation::ListTrustedTargets(v1::ListTrustedTargets {});
    assert!(!crate::owner::dispatch::needs_storage(&operation));
    let request = v1::Request {
        request_id: vec![1],
        owner_epoch: owner.epoch.to_vec(),
        operation: Some(operation.clone()),
        ..v1::Request::default()
    };
    assert!(owner.validate(&request).is_ok());
    let state = owner.owner_state_dir.clone().expect("production state dir");
    record(&state, "ssh:verified-earlier").unwrap();
    let Ok(Outcome::TrustedTargets(listed)) = owner.dispatch_trust(operation) else {
        panic!("expected the owner's record");
    };
    assert_eq!(listed.target_ids, ["ssh:verified-earlier"]);
}
