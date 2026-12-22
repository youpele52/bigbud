use super::fixture::{Run, code};
use crate::context::fixture::Sandbox;
use crate::protocol::{StepKind, StepState, ToolId};
use crate::route;
use std::time::Duration;

const LAUNCHER: &str = "home/.local/bin/omp";

/// A pretend oh-my-pi that replaces itself with `next` when it updates.
fn oh_my_pi(sandbox: &Sandbox, next: &str) -> Run {
    sandbox.write("home/next", next);
    sandbox.script(
        LAUNCHER,
        r#"case "$*" in
--version) echo omp/1.4.0 ;;
"update --check") printf 'Current version: 1.4.0\nNew version available: 1.5.0\n' ;;
update) cp "$HOME/next" "$0.new" && chmod 755 "$0.new" && mv "$0.new" "$0" ;;
esac"#,
    );
    let proof = sandbox.identified(ToolId::OhMyPi, LAUNCHER);
    let candidate = route::offer(&sandbox.context, &proof, None)
        .candidate
        .expect("offer");
    Run::new(sandbox, proof, candidate)
}

fn install(run: &Run) {
    let digest = run.approve("one");
    let kept = run.step("one", StepKind::Snapshot).result.expect("kept");
    assert_eq!(kept["kept"], "copy");
    run.engine
        .begin(run.install("one", 1, &digest))
        .expect("started");
    let status = run.wait("one");
    assert_eq!(status.state, StepState::Succeeded, "{:?}", status.failure);
}

#[test]
fn a_vendor_updater_replaces_its_own_file_and_is_verified() {
    let sandbox = Sandbox::new();
    let run = oh_my_pi(&sandbox, "#!/bin/sh\necho omp/1.5.0\n");
    install(&run);
    let result = run.step("one", StepKind::Verify).result.expect("verified");
    assert_eq!(result["version"], "1.5.0");
    // A program that works is never replaced by an older copy.
    assert_eq!(code(&run.step("one", StepKind::Restore)), "still_works");
}

#[test]
fn a_slow_first_start_is_not_a_broken_program() {
    let mut sandbox = Sandbox::new();
    sandbox.context.limits.identify = Duration::from_secs(1);
    let run = oh_my_pi(&sandbox, "#!/bin/sh\nsleep 2\necho omp/1.5.0\n");
    install(&run);
    let result = run.step("one", StepKind::Verify).result.expect("verified");
    assert_eq!(result["version"], "1.5.0");
}

#[test]
fn a_copied_program_that_no_longer_starts_is_put_back() {
    let sandbox = Sandbox::new();
    let run = oh_my_pi(&sandbox, "#!/bin/sh\nexit 1\n");
    install(&run);
    assert_eq!(
        code(&run.step("one", StepKind::Verify)),
        "version_unhealthy"
    );
    let restored = run.step("one", StepKind::Restore);
    assert_eq!(
        restored.state,
        StepState::Succeeded,
        "{:?}",
        restored.failure
    );
    assert_eq!(restored.result.expect("restored")["version"], "1.4.0");
    let version = sandbox
        .identified(ToolId::OhMyPi, LAUNCHER)
        .observed_version;
    assert_eq!(version.as_deref(), Some("1.4.0"));
}

#[test]
fn a_damaged_copy_is_never_put_back() {
    let sandbox = Sandbox::new();
    let run = oh_my_pi(&sandbox, "#!/bin/sh\nexit 1\n");
    install(&run);
    for entry in std::fs::read_dir(super::fixture::state(&sandbox)).expect("state") {
        let copy = entry.expect("entry").path().join("snapshot/0");
        if copy.is_file() {
            std::fs::write(copy, "damaged").expect("damage the copy");
        }
    }
    assert_eq!(code(&run.step("one", StepKind::Restore)), "restore_failed");
}

#[test]
fn only_a_single_program_file_can_be_restored() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let candidate = crate::brew::fixture::candidate(&proof, "2.0.0");
    let run = Run::new(&sandbox, proof, candidate);
    assert_eq!(
        code(&run.step("one", StepKind::Restore)),
        "restore_unsupported"
    );
}
