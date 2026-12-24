#![allow(clippy::unwrap_used, clippy::panic)]

use std::ffi::OsString;
use std::path::PathBuf;

use crate::error::SpecError;
use crate::spec::{Command, parse};

fn args(text: &str) -> Vec<OsString> {
    text.split(' ').map(OsString::from).collect()
}

const BASE: &str = "run --payload /opt/p --state /var/s";

#[test]
fn parses_a_complete_run() {
    let Command::Run(spec) = parse(args(&format!(
        "{BASE} --model-socket /run/m.sock --model-port 4100 --ro-bind /usr/lib=/usr/lib --env RUST_LOG=info --max-processes 64 -- /payload/codex app-server"
    )))
    .unwrap() else {
        panic!("expected run");
    };
    assert_eq!(spec.program, PathBuf::from("/payload/codex"));
    assert_eq!(spec.args, vec![OsString::from("app-server")]);
    assert_eq!(spec.model_port, Some(4100));
    assert_eq!(spec.env, vec![("RUST_LOG".to_owned(), "info".to_owned())]);
    assert_eq!(spec.limits.max_processes, 64);
    assert_eq!(spec.read_only.len(), 1);
}

#[test]
fn refuses_programs_outside_the_payload_and_traversal() {
    for program in ["/bin/sh", "/payload", "/payload/../bin/sh", "payload/x"] {
        assert!(
            parse(args(&format!("{BASE} -- {program}"))).is_err(),
            "{program}"
        );
    }
}

#[test]
fn refuses_loader_and_reserved_environment() {
    for env in [
        "LD_PRELOAD=/state/x.so",
        "HOME=/",
        "PATH=/bin",
        "lower=1",
        "1ABC=1",
        "=x",
    ] {
        assert_eq!(
            parse(args(&format!("{BASE} --env {env} -- /payload/x"))),
            Err(SpecError::Invalid("--env")),
            "{env}"
        );
    }
}

#[test]
fn refuses_binds_over_reserved_locations() {
    for bind in [
        "/usr=/",
        "/x=/payload/lib",
        "/x=/state",
        "/x=/dev",
        "/x=/proc/self",
        "/x=relative",
        "/x=/a/../b",
    ] {
        assert!(
            parse(args(&format!("{BASE} --ro-bind {bind} -- /payload/x"))).is_err(),
            "{bind}"
        );
    }
}

#[test]
fn model_socket_and_port_go_together() {
    assert!(parse(args(&format!("{BASE} --model-port 4100 -- /payload/x"))).is_err());
    assert!(parse(args(&format!("{BASE} --model-socket /run/m -- /payload/x"))).is_err());
    assert!(
        parse(args(&format!(
            "{BASE} --model-port 0 --model-socket /run/m -- /payload/x"
        )))
        .is_err()
    );
}

#[test]
fn every_launch_has_a_process_limit() {
    let Command::Run(spec) = parse(args(&format!("{BASE} -- /payload/x"))).unwrap() else {
        panic!("expected run");
    };
    assert_eq!(spec.limits.max_processes, 1024);
}

#[test]
fn duplicate_flags_are_refused() {
    assert_eq!(
        parse(args(
            "run --payload /a --payload /b --state /s -- /payload/x"
        )),
        Err(SpecError::Duplicate("--payload"))
    );
}

#[test]
fn probe_runs_the_staged_launcher_as_its_own_child() {
    let Command::Probe { spec, targets } = parse(args(
        "probe --payload /opt/p --state /var/s --model-port 4100 --sibling /w/sib.txt --agents /w/p/AGENTS.md --home /home/u",
    ))
    .unwrap() else {
        panic!("expected probe");
    };
    assert_eq!(spec.program, PathBuf::from("/payload/bigbud-linux-sandbox"));
    assert_eq!(spec.args.first(), Some(&OsString::from("probe-child")));
    assert_eq!(targets.home, PathBuf::from("/home/u"));
    assert!(spec.model_socket.is_none());
    assert!(parse(args("probe --payload /p --state /s --model-port 1 --model-socket /m --sibling /a --agents /b --home /c")).is_err());
}

#[test]
fn probe_child_needs_a_host_process_outside_the_sandbox() {
    let base = "probe-child --model-port 4100 --sibling /a --agents /b --home /c";
    let Command::ProbeChild { host_pid, .. } =
        parse(args(&format!("{base} --host-pid 42"))).unwrap()
    else {
        panic!("expected probe-child");
    };
    assert_eq!(host_pid, 42);
    // Missing, PID 1 (the sandbox's own init) and junk are refused.
    for extra in ["", " --host-pid 1", " --host-pid 0", " --host-pid x"] {
        assert!(parse(args(&format!("{base}{extra}"))).is_err());
    }
}
