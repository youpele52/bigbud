//! Uses a copy of `sleep` as the service, because a script would run as `/bin/sh`.

use super::{Restart, plan, running_services};
use crate::context::fixture::Sandbox;
use crate::protocol::{InstallationProof, RestartStatus, ToolId, UsageClass};
use crate::usage::usage;
use std::process::Command;
use std::time::{Duration, Instant};

const NAME: &str = "cliproxyapi";

fn keg(sandbox: &Sandbox, version: &str) -> String {
    sandbox.formula(NAME, NAME, version, version);
    let program = sandbox
        .root
        .join(format!("brew/Cellar/{NAME}/{version}/bin/{NAME}"));
    std::fs::remove_file(&program).expect("replace script");
    std::fs::copy("/bin/sleep", &program).expect("copy sleep");
    // macOS refuses to run a system program from another place under its own signature.
    let signed = Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-"])
        .arg(&program)
        .output()
        .expect("codesign runs");
    assert!(signed.status.success());
    program.display().to_string()
}

/// Starts it the way a service manager would: with no living parent of its own.
fn orphan(program: &str) -> u32 {
    let output = Command::new("/bin/sh")
        .args(["-c", "\"$0\" 60 >/dev/null 2>&1 & echo $!", program])
        .output()
        .expect("service starts");
    let pid = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .expect("pid");
    started(pid, program);
    pid
}

/// Until then the new process is still the shell that starts it.
fn started(pid: u32, program: &str) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while bigbud_system::process_identity::inspect(pid)
        .is_none_or(|process| process.executable != std::path::Path::new(program))
    {
        assert!(Instant::now() < deadline, "service did not start");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn stop(pid: u32) {
    let stopped = Command::new("/bin/kill").arg(pid.to_string()).status();
    assert!(stopped.expect("kill runs").success());
}

fn info(sandbox: &Sandbox, pid: u32) {
    sandbox.write(
        "brew/service",
        &format!(r#"[{{"name":"{NAME}","running":true,"pid":{pid}}}]"#),
    );
}

fn installed(sandbox: &Sandbox) -> InstallationProof {
    sandbox.identified(ToolId::CliProxyApi, &format!("brew/bin/{NAME}"))
}

fn settled(sandbox: &Sandbox) -> Option<RestartStatus> {
    match plan(&sandbox.context, &installed(sandbox), None).expect("plan") {
        Restart::Settled(status, _) => Some(status),
        Restart::Run(_) => None,
    }
}

#[test]
fn restarts_only_a_running_homebrew_service_that_is_still_old() {
    let sandbox = Sandbox::new();
    sandbox.homebrew();
    let old = keg(&sandbox, "1.0.0");
    assert_eq!(settled(&sandbox), Some(RestartStatus::NotRunning));
    assert!(running_services(&sandbox.context, &installed(&sandbox)).is_empty());

    let first = orphan(&old);
    info(&sandbox, first);
    let proof = installed(&sandbox);
    assert_eq!(settled(&sandbox), Some(RestartStatus::AlreadyCurrent));
    assert_eq!(running_services(&sandbox.context, &proof), ["CLIProxyAPI"]);
    let used = usage(&sandbox.context, &proof, std::process::id());
    assert_eq!(used.processes.len(), 1);
    assert_eq!(used.processes[0].class, UsageClass::ManagedService);

    let new = keg(&sandbox, "2.0.0");
    // Homebrew does not know this process, so somebody else started it.
    info(&sandbox, first + 1);
    assert_eq!(settled(&sandbox), Some(RestartStatus::NotOwned));
    info(&sandbox, first);
    let Restart::Run(run) = plan(&sandbox.context, &installed(&sandbox), None).expect("plan")
    else {
        panic!("the old service must restart");
    };
    let (command, confirm) = *run;
    assert_eq!(command.args, ["services", "restart", NAME]);
    assert_eq!(confirm.check(&sandbox.context), None);
    stop(first);
    let second = orphan(&new);
    let deadline = Instant::now() + Duration::from_secs(5);
    let version = loop {
        match confirm.check(&sandbox.context) {
            None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            version => break version,
        }
    };
    let after = settled(&sandbox);
    stop(second);
    assert_eq!(version.as_deref(), Some("2.0.0"));
    assert_eq!(after, Some(RestartStatus::AlreadyCurrent));
}

#[test]
fn a_proxy_started_by_bigbud_is_not_a_service_but_is_restarted() {
    let sandbox = Sandbox::new();
    sandbox.homebrew();
    let program = keg(&sandbox, "1.0.0");
    let mut child = Command::new("/bin/sh")
        .args(["-c", "\"$0\" 60 & echo $! ; wait", &program])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .expect("child");
    let mut line = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(child.stdout.take().expect("stdout")),
        &mut line,
    )
    .expect("pid");
    let pid: u32 = line.trim().parse().expect("pid");
    started(pid, &program);
    let restarted = running_services(&sandbox.context, &installed(&sandbox));
    // This test process stands in for the worker, whose own children are left out.
    let own = usage(&sandbox.context, &installed(&sandbox), child.id());
    stop(pid);
    child.wait().expect("ends");
    assert!(own.processes.is_empty());
    assert_eq!(restarted, ["CLIProxyAPI"]);
}
