use super::{MAX_APPROVALS, approve, read, revoke};
use crate::config::proxy_gate::{ApprovalRecord, ProxyKind};
use crate::v1::ErrorCode;
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

struct State(PathBuf);

impl Drop for State {
    fn drop(&mut self) {
        let _cleanup = fs::remove_dir_all(&self.0);
    }
}

fn state() -> State {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let index = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let root =
        std::env::temp_dir().join(format!("bb-proxy-approvals-{}-{index}", std::process::id()));
    let _stale = fs::remove_dir_all(&root);
    fs::create_dir(&root).expect("state dir");
    State(root)
}

fn record(target: &str, text: &str) -> ApprovalRecord {
    ApprovalRecord {
        target: target.into(),
        kind: ProxyKind::ProxyCommand,
        text: text.into(),
        path: "/usr/bin/nc".into(),
        digest: [7; 32],
    }
}

#[test]
fn records_round_trip_privately_and_replace_the_same_command() {
    let dir = state();
    assert_eq!(read(&dir.0).unwrap(), Vec::new());
    approve(&dir.0, record("a", "nc host 22 # 'quoted' \"text\"")).unwrap();
    approve(&dir.0, record("b", "nc other 22")).unwrap();
    let changed = ApprovalRecord {
        digest: [8; 32],
        ..record("a", "nc host 22 # 'quoted' \"text\"")
    };
    approve(&dir.0, changed.clone()).unwrap();
    assert_eq!(
        read(&dir.0).unwrap(),
        vec![record("b", "nc other 22"), changed]
    );
    let directory = dir.0.join("proxy-approvals");
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&directory), 0o700);
    assert_eq!(mode(&directory.join("approvals")), 0o600);
    assert_eq!(revoke(&dir.0, "b").unwrap().len(), 1);
    assert_eq!(read(&dir.0).unwrap().len(), 1);
}

#[test]
fn a_tampered_record_is_unavailable_and_the_store_is_bounded() {
    let dir = state();
    approve(&dir.0, record("a", "nc")).unwrap();
    let file = dir.0.join("proxy-approvals/approvals");
    fs::write(&file, "v1 proxy-command a zz 00 00\n").unwrap();
    assert_eq!(read(&dir.0), Err(ErrorCode::StorageUnavailable));
    fs::remove_file(&file).unwrap();
    for index in 0..MAX_APPROVALS {
        approve(&dir.0, record("a", &format!("nc {index}"))).unwrap();
    }
    assert_eq!(
        approve(&dir.0, record("a", "nc one-more")),
        Err(ErrorCode::OperationDenied)
    );
    assert_eq!(
        approve(&dir.0, record("bad target", "nc")),
        Err(ErrorCode::OperationDenied)
    );
}
