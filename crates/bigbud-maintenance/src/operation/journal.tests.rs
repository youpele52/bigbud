use super::Engine;
use super::fixture::{Run, state};
use super::journal::{Journal, now_ms};
use super::record::{Operation, Process, Record};
use crate::brew::fixture::candidate;
use crate::context::fixture::Sandbox;
use crate::protocol::{StepKind, StepState};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// What a worker that died during an install leaves behind.
fn left_behind(run: &Run, process: Option<Process>, age: u64) -> Operation {
    let step = run.input("one", StepKind::Install, 1).step;
    let mut record = Record::new(1, step, now_ms() - age);
    record.launched = true;
    record.process = process;
    Operation {
        operation_id: "one".to_owned(),
        steps: vec![record],
    }
}

fn reopen(sandbox: &Sandbox, run: Run, process: Option<Process>, age: u64) -> Run {
    let operation = left_behind(&run, process, age);
    let Run {
        engine,
        proof,
        candidate,
    } = run;
    drop(engine);
    let journal = Journal::open(&state(sandbox)).expect("journal");
    journal.access().save(&operation).expect("saved");
    drop(journal);
    Run::new(sandbox, proof, candidate)
}

fn github(sandbox: &Sandbox) -> Run {
    let proof = sandbox.github();
    let approved = candidate(&proof, "2.0.0");
    Run::new(sandbox, proof, approved)
}

fn own() -> Process {
    let pid = std::process::id();
    Process {
        pid,
        start_time: bigbud_system::process_usage::start_time(pid),
    }
}

#[test]
fn a_restarted_worker_follows_only_the_same_process() {
    let sandbox = Sandbox::new();
    let reused = Process {
        start_time: own().start_time.map(|time| time - 1),
        ..own()
    };
    let gone = Process {
        start_time: None,
        ..own()
    };
    let mut run = github(&sandbox);
    for (process, expected) in [
        (Some(own()), StepState::Running),
        (Some(reused), StepState::Unknown),
        (Some(gone), StepState::Unknown),
        (None, StepState::Unknown),
    ] {
        run = reopen(&sandbox, run, process, 0);
        assert_eq!(run.engine.status("one").expect("status").state, expected);
        // Whatever happened to it, the same install is never started again.
        let again = run
            .engine
            .begin(run.install("one", 2, "digest"))
            .expect("existing record");
        assert_eq!((again.state, again.attempt), (expected, 1));
    }
    assert_eq!(sandbox.calls("upgrade"), 0);
}

#[test]
fn an_installer_that_never_started_may_start_later() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    let digest = run.approve("one");
    let previews = sandbox.calls("upgrade");
    let step = run.install("one", 1, &digest).step;
    let journal_state = state(&sandbox);
    let Run {
        engine,
        proof,
        candidate,
    } = run;
    drop(engine);
    let journal = Journal::open(&journal_state).expect("journal");
    let mut operation = journal
        .access()
        .load("one")
        .expect("read")
        .expect("operation");
    operation.steps.push(Record::new(1, step, now_ms()));
    journal.access().save(&operation).expect("saved");
    drop(journal);

    let run = Run::new(&sandbox, proof, candidate);
    let status = run.engine.status("one").expect("status");
    let failure = status.failure.expect("failure");
    assert_eq!(status.state, StepState::Failed);
    assert_eq!(
        (failure.code.as_str(), failure.stage.as_str()),
        ("interrupted", "preflight")
    );
    run.engine
        .begin(run.install("one", 2, &digest))
        .expect("started");
    assert_eq!(run.wait("one").state, StepState::Succeeded);
    assert_eq!(sandbox.calls("upgrade"), previews + 1);
}

#[test]
fn one_worker_owns_a_private_directory() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    let second = Engine::open(&state(&sandbox), Arc::new(sandbox.context.clone()));
    assert!(second.is_err());
    run.approve("one");
    let folders = || fs::read_dir(state(&sandbox)).expect("state");
    let folder = folders()
        .map(|entry| entry.expect("entry").path())
        .find(|path| path.is_dir())
        .expect("operation folder");
    for path in [state(&sandbox), folder.clone()] {
        let mode = path.metadata().expect("mode").permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
    let mode = folder.join("state.json").metadata().expect("mode");
    assert_eq!(mode.permissions().mode() & 0o777, 0o600);

    drop(run);
    let link = sandbox.link(state(&sandbox), "linked-state");
    assert!(Journal::open(&link).is_err());
    assert!(Journal::open(std::path::Path::new("relative")).is_err());
}

#[test]
fn a_replaced_state_file_is_refused() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    run.approve("one");
    let journal = Journal::open(&sandbox.root.join("other")).expect("journal");
    let name = journal.folder("one").file_name().expect("name").to_owned();
    let folder = state(&sandbox).join(name);
    let moved = sandbox.root.join("moved.json");
    fs::rename(folder.join("state.json"), &moved).expect("move");
    std::os::unix::fs::symlink(&moved, folder.join("state.json")).expect("link");
    assert_eq!(run.engine.status("one"), Err("journal_unreadable"));
}

#[test]
fn old_entries_are_removed_but_never_a_running_one() {
    let sandbox = Sandbox::new();
    let mut run = github(&sandbox);
    for (process, age, expected) in [
        (Some(own()), 40 * DAY_MS, StepState::Running),
        (None, 29 * DAY_MS, StepState::Unknown),
    ] {
        run = reopen(&sandbox, run, process, age);
        assert_eq!(run.engine.status("one").expect("status").state, expected);
    }
    // An unknown step counts from the moment it was found, so age a finished one.
    let mut operation = left_behind(&run, None, 40 * DAY_MS);
    for record in &mut operation.steps {
        record.state = StepState::Failed;
        record.finished_at_ms = Some(now_ms() - 31 * DAY_MS);
    }
    drop(run);
    let journal = Journal::open(&state(&sandbox)).expect("journal");
    journal.access().save(&operation).expect("saved");
    drop(journal);
    let run = github(&sandbox);
    assert_eq!(
        run.engine.status("one").expect("status").state,
        StepState::Absent
    );
}

#[test]
fn acknowledging_removes_only_what_was_asked_for() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    sandbox.write("brew/upgrade", "echo broken; exit 1");
    let digest = run.approve("one");
    run.engine
        .begin(run.install("one", 1, &digest))
        .expect("started");
    run.wait("one");
    let outputs = || {
        walk(&state(&sandbox))
            .iter()
            .filter(|path| path.ends_with(".log"))
            .count()
    };
    assert_eq!(outputs(), 1);
    run.engine.acknowledge("one", false, false).expect("kept");
    assert_eq!(outputs(), 1);
    run.engine.acknowledge("one", true, false).expect("purged");
    assert_eq!(outputs(), 0);
    assert_eq!(
        run.engine.status("one").expect("status").state,
        StepState::Failed
    );
    run.engine.acknowledge("one", true, true).expect("removed");
    assert_eq!(
        run.engine.status("one").expect("status").state,
        StepState::Absent
    );
    run.engine
        .acknowledge("one", true, true)
        .expect("repeatable");
}

fn walk(folder: &std::path::Path) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).expect("folder") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            found.extend(walk(&path));
        } else {
            found.push(path.display().to_string());
        }
    }
    found
}

/// The rule that no code path here can stop an installer, checked where it could be broken.
#[test]
fn the_engine_contains_no_way_to_signal_a_process() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/operation");
    for path in walk(&folder) {
        if !path.ends_with(".tests.rs") {
            let source = fs::read_to_string(&path).expect("source");
            for word in ["kill(", "libc::", "SIGTERM", "SIGKILL", "terminate("] {
                assert!(!source.contains(word), "{path} contains {word}");
            }
        }
    }
}
