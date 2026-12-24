#![allow(clippy::unwrap_used, clippy::panic)]

use std::ffi::OsString;

use crate::error::SpecError;
use crate::spec::paths::{absolute, derived_profile, payload_program, pipe_name, within};
use crate::spec::{Command, LAUNCHER_NAME, parse, probe_child_args};

fn args(text: &str) -> Vec<OsString> {
    text.split(' ').map(OsString::from).collect()
}

const BASE: &str = r"run --payload C:\opt\p --state C:\var\s";

#[test]
fn parses_a_complete_run() {
    let Command::Run(spec) = parse(args(&format!(
        r"{BASE} --model-pipe \\.\pipe\bigbud-model-1 --env RUST_LOG=info --max-memory-bytes 268435456 -- bin\codex.exe app-server"
    )))
    .unwrap() else {
        panic!("expected run");
    };
    assert_eq!(spec.program, r"bin\codex.exe");
    assert_eq!(spec.args, vec!["app-server".to_owned()]);
    assert_eq!(spec.model_pipe.as_deref(), Some(r"\\.\pipe\bigbud-model-1"));
    assert_eq!(spec.env, vec![("RUST_LOG".to_owned(), "info".to_owned())]);
    assert_eq!(spec.limits.max_memory_bytes, 268_435_456);
    assert_eq!(spec.profile, derived_profile(r"C:\var\s"));
}

#[test]
fn canonicalises_drive_paths_and_refuses_other_forms() {
    assert_eq!(absolute(r"c:/Users/a/", "x").unwrap(), r"C:\Users\a");
    assert_eq!(absolute(r"\\?\D:\w\p", "x").unwrap(), r"D:\w\p");
    for bad in [
        r"C:\",
        r"C:foo",
        r"\foo",
        r"\\server\share\x",
        r"\\.\C:\x",
        r"\\?\UNC\server\share",
        r"C:\a\..\b",
        r"C:\a\.\b",
        r"C:\a\\b",
        r"C:\a\file.txt:stream",
        r"C:\a\NUL",
        r"C:\a\com1.txt",
        r"C:\a\LPT¹",
        r"C:\a\trailing.",
        r"C:\a\trailing ",
        r"C:\a\wild*",
        "relative",
    ] {
        assert!(absolute(bad, "x").is_err(), "{bad}");
    }
}

#[test]
fn programs_are_payload_relative_executables() {
    assert_eq!(payload_program("node/node.exe").unwrap(), r"node\node.exe");
    for bad in [
        r"C:\Windows\System32\cmd.exe",
        r"..\cmd.exe",
        r"\cmd.exe",
        "run.cmd",
        "codex",
        r"bin\\codex.exe",
    ] {
        assert!(payload_program(bad).is_err(), "{bad}");
    }
}

#[test]
fn model_pipes_are_local_and_plainly_named() {
    assert!(pipe_name(r"\\.\pipe\bigbud.model_1-a").is_ok());
    for bad in [
        r"\\server\pipe\x",
        r"\\.\pipe\",
        r"\\.\pipe\a\b",
        r"\\.\pipe\a b",
        "pipe",
    ] {
        assert!(pipe_name(bad).is_err(), "{bad}");
    }
}

#[test]
fn refuses_loader_and_reserved_environment() {
    for env in [
        "PATH=C:\\x",
        "USERPROFILE=C:\\",
        "HOME=C:\\",
        "TEMP=x",
        "TMP=x",
        "APPDATA=x",
        "LOCALAPPDATA=x",
        "SYSTEMROOT=x",
        "WINDIR=x",
        "__COMPAT_LAYER=RunAsInvoker",
        "COR_PROFILER_PATH=x.dll",
        "CORECLR_PROFILER_PATH=x.dll",
        "BIGBUD_MODEL_PIPE_IN=4",
        "SystemRoot=x",
        "1ABC=1",
        "=x",
    ] {
        assert_eq!(
            parse(args(&format!("{BASE} --env {env} -- x.exe"))),
            Err(SpecError::Invalid("--env")),
            "{env}"
        );
    }
}

#[test]
fn payload_and_state_must_not_overlap() {
    for (payload, state) in [
        (r"C:\a", r"C:\a\s"),
        (r"C:\a\p", r"c:\A"),
        (r"C:\a", r"C:\A"),
    ] {
        assert!(
            parse(args(&format!(
                "run --payload {payload} --state {state} -- x.exe"
            )))
            .is_err(),
            "{payload} {state}"
        );
    }
    assert!(!within(r"C:\ab", r"C:\a"));
}

#[test]
fn profile_names_are_checked_and_derived_names_fit() {
    assert!(parse(args(&format!("{BASE} --profile bigbud.custom-1 -- x.exe"))).is_ok());
    for bad in [
        "other.name",
        "bigbud.",
        "bigbud.UPPER",
        &format!("bigbud.{}", "a".repeat(60)),
    ] {
        assert!(
            parse(args(&format!("{BASE} --profile {bad} -- x.exe"))).is_err(),
            "{bad}"
        );
    }
    let derived = derived_profile(r"C:\var\s");
    assert!(derived.len() <= 64 && derived.starts_with("bigbud.sandbox."));
    assert_eq!(derived, derived_profile(r"c:\VAR\S"));
    assert_ne!(derived, derived_profile(r"C:\var\t"));
}

#[test]
fn memory_limit_has_a_floor_and_a_default() {
    assert!(parse(args(&format!("{BASE} --max-memory-bytes 1024 -- x.exe"))).is_err());
    let Command::Run(spec) = parse(args(&format!("{BASE} -- x.exe"))).unwrap() else {
        panic!("expected run");
    };
    assert_eq!(spec.limits.max_memory_bytes, 4 * 1024 * 1024 * 1024);
}

#[test]
fn duplicate_flags_are_refused() {
    assert_eq!(
        parse(args(
            r"run --payload C:\a --payload C:\b --state C:\s -- x.exe"
        )),
        Err(SpecError::Duplicate("--payload"))
    );
}

#[test]
fn probe_runs_the_staged_launcher_as_its_own_child() {
    let Command::Probe { spec, targets } = parse(args(
        r"probe --payload C:\p --state C:\s --sibling C:\w\sib.txt --agents C:\w\p\AGENTS.md --home C:\Users\u --system-file C:\ProgramData\bigbud\probe.txt",
    ))
    .unwrap() else {
        panic!("expected probe");
    };
    assert_eq!(spec.program, LAUNCHER_NAME);
    assert!(spec.model_pipe.is_none());
    let child: Vec<OsString> = probe_child_args(&spec, &targets, 4100, true)
        .into_iter()
        .map(OsString::from)
        .collect();
    let Command::ProbeChild {
        targets: parsed,
        payload,
        state,
        loopback_port,
        public_reachable,
    } = parse(child).unwrap()
    else {
        panic!("expected probe-child");
    };
    assert_eq!(parsed, targets);
    assert_eq!((payload.as_str(), state.as_str()), (r"C:\p", r"C:\s"));
    assert_eq!(loopback_port, 4100);
    assert!(public_reachable);
    let unreachable = probe_child_args(&spec, &targets, 4100, false);
    assert!(matches!(
        parse(unreachable.into_iter().map(OsString::from).collect()),
        Ok(Command::ProbeChild {
            public_reachable: false,
            ..
        })
    ));
    assert!(parse(args(r"probe --payload C:\p --state C:\s --model-pipe \\.\pipe\m --sibling C:\a --agents C:\b --home C:\c --system-file C:\d")).is_err());
}
