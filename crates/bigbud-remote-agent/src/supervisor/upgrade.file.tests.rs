use super::*;
use std::os::unix::fs::PermissionsExt;

fn root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("bigbud-handoff-{}-{name}", std::process::id()));
    let _stale = std::fs::remove_dir_all(&root);
    std::fs::create_dir(&root).unwrap();
    root
}

fn handoff() -> HostHandoff {
    HostHandoff {
        format: 1,
        agent_epoch: "epoch".to_owned(),
        ..Default::default()
    }
}

#[test]
fn a_saved_host_reads_back_and_is_private_and_removed() {
    let root = root("round-trip");
    let saved = Saved::write(&root, &handoff()).unwrap();
    let mode = std::fs::metadata(saved.path()).unwrap().permissions();
    assert_eq!(mode.mode() & 0o777, 0o600);
    assert_eq!(read(saved.path()).unwrap(), handoff());
    let path = saved.path().to_owned();
    drop(saved);
    assert!(!path.exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn damaged_shortened_and_shared_files_are_refused() {
    let root = root("damaged");
    let saved = Saved::write(&root, &handoff()).unwrap();
    let good = std::fs::read(saved.path()).unwrap();
    for position in 0..good.len() {
        let mut bad = good.clone();
        bad[position] ^= 1;
        std::fs::write(saved.path(), bad).unwrap();
        assert!(read(saved.path()).is_err(), "byte {position}");
        std::fs::write(saved.path(), &good[..position]).unwrap();
        assert!(read(saved.path()).is_err(), "length {position}");
    }
    std::fs::write(saved.path(), &good).unwrap();
    assert!(read(saved.path()).is_ok());
    std::fs::set_permissions(saved.path(), std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(read(saved.path()).is_err());
    drop(saved);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_link_in_place_of_the_file_is_replaced_not_followed() {
    let root = root("link");
    let target = root.join("target");
    std::fs::write(&target, b"keep").unwrap();
    std::os::unix::fs::symlink(&target, path(&root)).unwrap();
    assert!(read(&path(&root)).is_err());
    let _saved = Saved::write(&root, &handoff()).unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"keep");
    std::fs::remove_dir_all(root).unwrap();
}
