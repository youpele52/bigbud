//! Separate from the unit tests, which count this process's own children.
#![cfg(unix)]
use bigbud_system::process_usage::{ProcessTable, start_time};
use std::path::PathBuf;

#[test]
fn finds_this_process_by_file_and_by_folder() {
    let executable = std::env::current_exe().expect("test executable");
    let folder = executable.parent().expect("folder").to_path_buf();
    let table = ProcessTable::read().expect("process table");
    for root in [executable, folder] {
        assert!(
            table
                .using(&[root])
                .iter()
                .any(|process| process.pid == std::process::id())
        );
    }
    assert!(
        table
            .using(&[PathBuf::from("/nonexistent/tool")])
            .is_empty()
    );
}

#[test]
fn finds_a_script_by_argument_and_knows_its_parent() {
    let script = std::env::temp_dir().join(format!("bigbud-usage-{}.sh", std::process::id()));
    std::fs::write(&script, "read line\n").expect("script");
    let mut child = std::process::Command::new("/bin/sh")
        .arg(&script)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .expect("fixture child");
    let table = ProcessTable::read().expect("process table");
    let found = table
        .using(std::slice::from_ref(&script))
        .iter()
        .any(|process| process.pid == child.id());
    let descendant = table.is_descendant(child.id(), std::process::id());
    let started = start_time(child.id());
    drop(child.stdin.take());
    child.wait().expect("fixture exits");
    std::fs::remove_file(&script).expect("remove script");
    assert!(found && descendant && started.is_some());
    assert_eq!(start_time(child.id()), None);
    assert!(!table.is_descendant(std::process::id(), child.id()));
}
