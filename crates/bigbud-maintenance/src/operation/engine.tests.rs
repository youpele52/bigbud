use super::fixture::{Run, code};
use crate::brew::fixture::candidate;
use crate::context::Limits;
use crate::context::fixture::Sandbox;
use crate::protocol::{StepKind, StepState};
use std::time::Duration;

fn github(sandbox: &Sandbox) -> Run {
    let proof = sandbox.github();
    let approved = candidate(&proof, "2.0.0");
    Run::new(sandbox, proof, approved)
}

/// D3: an install used to be killed after 30 seconds. Every limit is far shorter than this one.
#[test]
fn an_install_longer_than_every_limit_finishes_and_runs_once() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let approved = candidate(&proof, "2.0.0");
    sandbox.write(
        "brew/upgrade",
        &format!("sleep 2\n{}", sandbox.upgrade_to("2.0.0")),
    );
    let mut context = sandbox.context.clone();
    let short = Duration::from_millis(1_500);
    context.limits = Limits {
        identify: short,
        offer: short,
        preview: short,
        verify: short,
        service: short,
    };
    let run = Run::with(&sandbox, context, proof, approved);
    assert_eq!(
        run.step("one", StepKind::Refresh).state,
        StepState::Succeeded
    );
    let digest = run.approve("one");
    let snapshot = run.step("one", StepKind::Snapshot);
    assert_eq!(snapshot.result.expect("kept")["kept"], "version_folder");
    let started = run
        .engine
        .begin(run.install("one", 1, &digest))
        .expect("started");
    assert_eq!(started.state, StepState::Running);
    // Asking again, in any way, answers with the same install.
    for attempt in [1, 2] {
        std::thread::sleep(Duration::from_millis(300));
        let same = run
            .engine
            .begin(run.install("one", attempt, &digest))
            .expect("same step");
        assert_eq!((same.state, same.attempt), (StepState::Running, 1));
    }
    let done = run.wait("one");
    assert_eq!(done.state, StepState::Succeeded, "{:?}", done.failure);
    let verified = run.step("one", StepKind::Verify);
    let result = verified.result.expect("verified");
    assert_eq!(result["version"], "2.0.0");
    assert_eq!(result["newer_than_approved"], false);
    let repeated = run
        .engine
        .begin(run.install("one", 3, &digest))
        .expect("existing record");
    assert_eq!(repeated.attempt, 1);
    assert_eq!(sandbox.calls("upgrade --formula"), 1);
    assert_eq!(sandbox.calls("update"), 1);
}

#[test]
fn nothing_starts_without_the_exact_approved_plan() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    let digest = run.approve("one");
    let mut attempt = 0;
    let mut refused = |change: &dyn Fn(&mut crate::protocol::StepInput)| {
        attempt += 1;
        let mut input = run.install("one", attempt, &digest);
        change(&mut input.step);
        run.engine.begin(input).expect("recorded");
        let status = run.wait("one");
        assert_eq!(status.failure.as_ref().expect("failure").stage, "preflight");
        code(&status).to_owned()
    };
    assert_eq!(refused(&|step| step.grant = None), "not_authorized");
    assert_eq!(
        refused(&|step| step.grant.as_mut().expect("grant").grant_generation = 0),
        "not_authorized"
    );
    assert_eq!(
        refused(&|step| step.approved_digest = None),
        "approval_changed"
    );
    assert_eq!(
        refused(&|step| step.approved_digest = Some("other".to_owned())),
        "approval_changed"
    );
    assert_eq!(
        refused(&|step| step.candidate.version = "3.0.0".to_owned()),
        "approval_changed"
    );
    // A program that was replaced since the preview is no longer the approved one.
    sandbox.formula("gh", "gh", "1.5.0", "1.5.0");
    assert_eq!(refused(&|_| {}), "identity_changed");
    assert_eq!(sandbox.calls("upgrade --formula"), 0);
}

#[test]
fn a_failed_installer_reports_its_redacted_output() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    sandbox.write(
        "brew/upgrade",
        "i=0; while [ $i -lt 9000 ]; do echo \"line $i\"; i=$((i+1)); done
echo \"Error: token=abc123 at $HOME/x: No space left on device\" >&2; exit 7",
    );
    let digest = run.approve("one");
    run.engine
        .begin(run.install("one", 1, &digest))
        .expect("started");
    let failure = run.wait("one").failure.expect("failure");
    assert_eq!(
        (failure.code.as_str(), failure.stage.as_str()),
        ("installer_exit", "install")
    );
    assert_eq!(failure.exit_code, Some(7));
    assert!(failure.truncated);
    let output = failure.output.expect("output");
    assert!(output.ends_with("Error: token=[redacted] at ~/x: No space left on device"));
    assert!(output.lines().count() <= 200 && output.len() <= 16 * 1024);
    assert_eq!(
        code(&run.step("one", StepKind::Verify)),
        "version_unchanged"
    );
}

#[test]
fn a_changed_plan_stops_at_the_preview_with_homebrews_words() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    sandbox.write("brew/preview", "==> Something else entirely\n");
    let status = run.step("one", StepKind::Preview);
    assert_eq!(code(&status), "unknown_change");
    let output = status.failure.and_then(|failure| failure.output);
    assert_eq!(output.as_deref(), Some("==> Something else entirely"));
}

#[test]
fn a_newer_working_version_is_reported_and_an_unhealthy_one_is_not() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    sandbox.formula("gh", "gh", "2.1.0", "2.1.0");
    let result = run.step("one", StepKind::Verify).result.expect("healthy");
    assert_eq!(result["newer_than_approved"], true);
    sandbox.script("brew/Cellar/gh/2.1.0/bin/gh", "exit 1");
    assert_eq!(
        code(&run.step("two", StepKind::Verify)),
        "version_unhealthy"
    );
}

#[test]
fn a_second_update_with_the_same_installer_waits() {
    let sandbox = Sandbox::new();
    let run = github(&sandbox);
    sandbox.write("brew/upgrade", "sleep 1");
    let first = run.approve("one");
    let second = run.approve("two");
    run.engine
        .begin(run.install("one", 1, &first))
        .expect("first starts");
    while sandbox.calls("upgrade --formula") == 0 {
        std::thread::sleep(Duration::from_millis(10));
    }
    let install = |attempt| {
        run.engine
            .begin(run.install("two", attempt, &second))
            .expect("recorded");
        run.wait("two")
    };
    assert_eq!(code(&install(1)), "installer_busy");
    assert_eq!(run.wait("one").state, StepState::Succeeded);
    // Nothing was started for it, so it may be tried again.
    assert_eq!(install(2).state, StepState::Succeeded);
}
