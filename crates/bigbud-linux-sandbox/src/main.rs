//! Entry point: parse, dispatch, map to an exit code. Exit 125 is a setup
//! refusal (reason on stderr as JSON); probe verdicts go to stdout as JSON.

use std::process::ExitCode;

use bigbud_linux_sandbox::error::SandboxError;
use bigbud_linux_sandbox::spec::{self, Command};

const SETUP_REFUSED: u8 = 125;
const NOT_QUALIFIED: u8 = 3;

fn refusal(error: &SandboxError) -> ExitCode {
    eprintln!(
        "{}",
        serde_json::json!({ "bigbudSandboxError": { "reason": error.reason(), "detail": error.to_string() } })
    );
    ExitCode::from(SETUP_REFUSED)
}

fn main() -> ExitCode {
    let command = match spec::parse(std::env::args_os().skip(1).collect()) {
        Ok(command) => command,
        Err(error) => {
            eprintln!(
                "{}",
                serde_json::json!({ "bigbudSandboxError": { "reason": "usage", "detail": error.to_string() } })
            );
            return ExitCode::from(2);
        }
    };
    dispatch(command)
}

#[cfg(target_os = "linux")]
fn dispatch(command: Command) -> ExitCode {
    use bigbud_linux_sandbox::linux::{launch, probe_run};
    match command {
        Command::Run(spec) => match launch::run(&spec, None) {
            Ok(code) => ExitCode::from(u8::try_from(code).unwrap_or(u8::MAX)),
            Err(error) => refusal(&error),
        },
        Command::Probe { spec, targets } => {
            let verdict = probe_run::probe(&spec, &targets);
            println!("{verdict}");
            if verdict.get("qualified") == Some(&serde_json::Value::Bool(true)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(NOT_QUALIFIED)
            }
        }
        Command::ProbeChild {
            targets,
            model_port,
            host_pid,
        } => match bigbud_linux_sandbox::probe::checks::run(&targets, model_port, host_pid) {
            Ok(_) => ExitCode::SUCCESS,
            Err(_) => ExitCode::from(1),
        },
    }
}

#[cfg(not(target_os = "linux"))]
fn dispatch(command: Command) -> ExitCode {
    if let Command::Probe { .. } = command {
        println!(
            "{}",
            serde_json::json!({ "version": 1, "qualified": false, "reason": "platform-unsupported", "checks": [] })
        );
        return ExitCode::from(NOT_QUALIFIED);
    }
    refusal(&SandboxError::PlatformUnsupported)
}
