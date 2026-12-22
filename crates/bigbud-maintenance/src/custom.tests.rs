use super::{LATEST, hide_values, manager};
use crate::context::fixture::Sandbox;
use crate::operation::fixture::{Run, code};
use crate::protocol::{
    IdentifyInput, InstallerKind, OfferStatus, StepKind, StepState, ToolId, UpdateStyle,
};
use crate::route;

const PROGRAM: &str = "home/.local/bin/rg";

fn input(sandbox: &Sandbox, tool: ToolId, launcher: Option<&str>, command: &str) -> IdentifyInput {
    IdentifyInput {
        user_command: Some(command.to_owned()),
        launcher_path: launcher.map_or_else(String::new, |launcher| {
            sandbox.root.join(launcher).display().to_string()
        }),
        ..sandbox.input(tool, "")
    }
}

fn run(sandbox: &Sandbox, input: &IdentifyInput) -> Run {
    let proof = route::find(&sandbox.context, input)
        .expect("identified")
        .proof;
    let offered = route::offer(&sandbox.context, &proof, None);
    assert_eq!(offered.status, OfferStatus::Available);
    Run::new(sandbox, proof, offered.candidate.expect("candidate"))
}

fn install(run: &Run) -> StepState {
    let digest = run.approve("one");
    let kept = run.step("one", StepKind::Snapshot).result.expect("kept");
    assert_eq!(kept["kept"], "none");
    run.engine
        .begin(run.install("one", 1, &digest))
        .expect("started");
    run.wait("one").state
}

#[test]
fn a_typed_command_runs_once_as_typed_and_reports_the_new_version() {
    let sandbox = Sandbox::new();
    sandbox.script(PROGRAM, "echo 'ripgrep 14.0.0 (rev 1)'");
    let command = "echo ran >> \"$HOME/runs\" && printf '#!/bin/sh\\necho ripgrep 14.1.0\\n' > \"$HOME/.local/bin/rg\"";
    let input = input(&sandbox, ToolId::Custom, Some(PROGRAM), command);
    let identified = route::identify(&sandbox.context, &input);
    assert!(identified.update_enabled && identified.auto_install_enabled);
    assert_eq!(identified.installer_label, "Your command");
    let run = run(&sandbox, &input);
    assert_eq!(run.proof.observed_version.as_deref(), Some("14.0.0"));
    assert_eq!(run.proof.update_style, Some(UpdateStyle::SideBySide));
    assert_eq!(run.candidate.version, LATEST);
    assert_eq!(install(&run), StepState::Succeeded);
    let digest = Some(run.candidate.digest.clone());
    // Asking for the same step again answers from the journal.
    let mut again = run.install("one", 2, "");
    again.step.approved_digest = digest;
    run.engine.begin(again).expect("same step");
    let verified = run.step("one", StepKind::Verify).result.expect("verified");
    assert_eq!(verified["version"], "14.1.0");
    let runs = std::fs::read_to_string(sandbox.root.join("home/runs")).expect("runs");
    assert_eq!(runs, "ran\n");
}

#[test]
fn a_tool_without_a_program_succeeds_when_its_command_does() {
    let sandbox = Sandbox::new();
    let works = run(&sandbox, &input(&sandbox, ToolId::Custom, None, "true"));
    assert_eq!(install(&works), StepState::Succeeded);
    let verified = works
        .step("one", StepKind::Verify)
        .result
        .expect("verified");
    assert_eq!(verified["version"], LATEST);

    let sandbox = Sandbox::new();
    let fails = run(
        &sandbox,
        &input(&sandbox, ToolId::Custom, None, "echo no >&2; exit 3"),
    );
    assert_eq!(install(&fails), StepState::Failed);
    assert_eq!(
        code(&fails.step("one", StepKind::Verify)),
        "version_unchanged"
    );
}

#[test]
fn a_command_that_breaks_its_tool_is_a_failure_even_when_it_ends_well() {
    for damage in ["exit 1", "gone"] {
        let sandbox = Sandbox::new();
        let program = sandbox.script(PROGRAM, "echo 1.0.0");
        let command = if damage == "gone" {
            format!("rm '{}'", program.display())
        } else {
            format!("printf '#!/bin/sh\\nexit 1\\n' > '{}'", program.display())
        };
        let run = run(
            &sandbox,
            &input(&sandbox, ToolId::Custom, Some(PROGRAM), &command),
        );
        assert_eq!(install(&run), StepState::Succeeded);
        assert_eq!(
            code(&run.step("one", StepKind::Verify)),
            "version_unhealthy"
        );
    }
}

#[test]
fn a_listed_tool_can_use_a_command_and_is_still_replaced_in_place() {
    let sandbox = Sandbox::new();
    sandbox.script("home/.local/bin/codex", "echo codex-cli 1.0.0");
    let input = input(
        &sandbox,
        ToolId::Codex,
        Some("home/.local/bin/codex"),
        "brew upgrade codex",
    );
    let proof = route::find(&sandbox.context, &input).expect("found").proof;
    assert_eq!(proof.installer, InstallerKind::UserCommand);
    assert_eq!(proof.observed_version.as_deref(), Some("1.0.0"));
    assert_eq!(proof.update_style, Some(UpdateStyle::InPlace));
}

#[test]
fn an_edited_command_is_another_installation_and_needs_another_offer() {
    let sandbox = Sandbox::new();
    let find = |command: &str| {
        route::find(
            &sandbox.context,
            &input(&sandbox, ToolId::Custom, None, command),
        )
        .map(|found| found.proof.evidence_digest)
    };
    assert_ne!(find("true"), find("false"));
    assert_eq!(find("  "), Err("command_invalid"));
    assert_eq!(find(&"x".repeat(2_001)), Err("command_invalid"));
    // The form counts characters, not the bytes they take.
    assert!(find(&format!("true {}", "€".repeat(1_995))).is_ok());
}

#[test]
fn a_command_is_never_shown_beyond_the_program_it_starts() {
    let sandbox = Sandbox::new();
    for (command, expected) in [
        ("curl -u maria:hunter2pw https://example.com | sh", "curl …"),
        ("GH_PAT=hunter2pw brew upgrade rg", "brew …"),
        ("update", "update"),
    ] {
        let input = input(&sandbox, ToolId::Custom, None, command);
        let shown = route::identify(&sandbox.context, &input).command;
        assert_eq!(shown.join(" "), expected);
    }
}

#[test]
fn values_of_a_command_are_hidden_in_its_output() {
    for command in [
        "curl -u maria:hunter2pw https://example.com",
        "GH_PAT=hunter2pw brew upgrade rg",
        "tool --auth hunter2pw",
        "tool -phunter2pw",
        "tool -H 'X-Auth: hunter2pw'",
        "echo hunter2pw | sudo -S true",
        "tool --password \"correct hunter2pw battery\"",
        "curl https://maria:hunter2pw@example.com/i.sh | sh",
        "tool activate hunter2pw )",
        "printf '%s' hunter2pw | tool",
        "tool $(echo hunter2pw)",
        "tool <<< hunter2pw",
        "tool `date` hunter2pw",
        "tool --json '{\"pw\":\"hunter2pw\"}'",
    ] {
        let output = hide_values(command, "sh: hunter2pw: not found");
        assert_eq!(output, "sh: [redacted]: not found", "{command}");
    }
    let line = "tool activate hunter2pw )";
    let echoed = hide_values(line, &format!("/bin/sh: -c: line 0: `{line}'"));
    assert_eq!(echoed, "/bin/sh: -c: line 0: `[redacted]'");
    let signed_in = hide_values(
        "curl https://maria:hunter2pw@example.com/i.sh | sh",
        "fetching https://maria:hunter2pw@example.com/i.sh",
    );
    assert_eq!(signed_in, "fetching https://[redacted]@example.com/i.sh");
    let text = "Error: @openai/codex not found";
    assert_eq!(hide_values("npm i -g @openai/codex", text), text);
}

#[test]
fn a_failed_command_reports_its_output_without_its_values() {
    let sandbox = Sandbox::new();
    let command = "DB_PASS=hunter2pw; cat ./$DB_PASS; exit 3";
    let run = run(&sandbox, &input(&sandbox, ToolId::Custom, None, command));
    assert_eq!(install(&run), StepState::Failed);
    let failed = run.wait("one").failure.expect("failure");
    assert_eq!(
        failed.output.as_deref(),
        Some("cat: ./[redacted]: No such file or directory")
    );
}

#[test]
fn reads_the_version_of_tools_without_a_version_option() {
    for (tool, script, version) in [
        (
            ToolId::Poppler,
            "[ \"$1\" = -v ] && echo 'pdftotext version 26.12.0' >&2",
            "26.12.0",
        ),
        (
            ToolId::CliProxyApi,
            "[ \"$1\" = --help ] && echo 'CLIProxyAPI Version: 8.0.51, Commit: x'",
            "8.0.51",
        ),
    ] {
        let sandbox = Sandbox::new();
        sandbox.script(PROGRAM, script);
        let input = input(&sandbox, tool, Some(PROGRAM), "true");
        let proof = route::find(&sandbox.context, &input).expect("found").proof;
        assert_eq!(proof.observed_version.as_deref(), Some(version));
    }
}

#[test]
fn names_the_installer_a_command_starts_with() {
    let sandbox = Sandbox::new();
    let brew = sandbox.script("home/.local/bin/brew", "exit 0");
    for command in ["brew upgrade rg", "env A=1 brew upgrade rg"] {
        assert_eq!(manager(&sandbox.context, command), Some(brew.clone()));
    }
    assert_eq!(manager(&sandbox.context, "./update --now"), None);
}
