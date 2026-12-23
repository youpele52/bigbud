//! Read-only Pi and OMP extensions per private hook runtime, never installed in user settings.
use super::terminal_hook_claude::{Event, Kind};
use std::ffi::OsString;
use std::io::Write;
use std::path::PathBuf;

pub(super) struct Extension(PathBuf);

impl Drop for Extension {
    fn drop(&mut self) {
        // Best effort: this directory is disposable and contains no credentials.
        let _ = std::fs::remove_file(&self.0);
    }
}

// Only opt in known interactive forms. In particular never prepend options to a subcommand,
// an RPC invocation, or a request that disabled extension loading.
pub fn interactive(args: &[OsString]) -> bool {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let Some(arg) = arg.to_str() else {
            return false;
        };
        let (key, inline) = match arg.split_once('=') {
            Some((key, value)) => (key, Some(value)),
            None => (arg, None),
        };
        match key {
            "-c" | "--continue" | "--no-session" if inline.is_none() => continue,
            "--resume" | "-r" if inline.is_none() && args.len() == 0 => continue,
            "--model" | "--provider" | "--resume" | "-r" | "--extension" | "-e" | "--hook" => {
                let value = inline.or_else(|| args.next()?.to_str());
                if !value.is_some_and(|v| !v.is_empty() && !v.starts_with('-')) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

pub(super) fn prefix(
    owner: &mut super::HookOwner,
    provider: &str,
    args: &[OsString],
) -> Option<Vec<String>> {
    if !interactive(args) {
        return None;
    }
    let socket = owner.callback_socket().to_owned();
    // Pi imports the bounded callback sender from the sibling OMP module.
    let omp = install(
        &mut owner.omp,
        socket.with_file_name("omp.mjs"),
        include_bytes!("terminal_hook_omp.mjs"),
    )?;
    let script = match provider {
        "ohMyPi" => omp,
        "pi" => install(
            &mut owner.pi,
            socket.with_file_name("pi.mjs"),
            include_bytes!("terminal_hook_pi.mjs"),
        )?,
        _ => return None,
    };
    Some(vec!["--extension".into(), script])
}

fn install(slot: &mut Option<Extension>, path: PathBuf, source: &[u8]) -> Option<String> {
    if slot.is_none() {
        let mut file = std::fs::File::create_new(&path).ok()?;
        let extension = Extension(path);
        file.write_all(source).ok()?;
        *slot = Some(extension);
    }
    Some(slot.as_ref()?.0.to_str()?.into())
}

pub(super) fn normalize(input: &[u8]) -> Option<Event> {
    let kind = match input {
        b"start" => Kind::SessionStart,
        b"working" => Kind::TurnStart,
        b"approval" => Kind::ApprovalShown,
        b"approval-closed" => Kind::ToolDone,
        b"question" => Kind::QuestionShown,
        b"question-closed" => Kind::QuestionDone,
        b"finished" => Kind::TurnFinished,
        b"failed" => Kind::TurnFailed,
        b"interrupted" => Kind::TurnInterrupted,
        b"exit" => Kind::SessionEnd,
        _ => return None,
    };
    // Correlation is private to the launch; no provider session ID or content is needed.
    Some(Event {
        kind,
        session: "omp".into(),
        prompt: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_interactive_omp_arguments_and_fixed_facts() {
        for args in ["", "--continue", "--resume abc", "--model=m -e user.js"] {
            assert!(interactive(
                &args
                    .split_whitespace()
                    .map(OsString::from)
                    .collect::<Vec<_>>()
            ));
        }
        for args in [
            "auth",
            "--mode=rpc",
            "--model m -p",
            "--no-extensions",
            "--no-tools",
            "-r --help",
            "update",
        ] {
            assert!(!interactive(
                &args
                    .split_whitespace()
                    .map(OsString::from)
                    .collect::<Vec<_>>()
            ));
        }
        assert!(normalize(b"finished with content").is_none());
        assert_eq!(
            normalize(b"interrupted").map(|event| event.kind),
            Some(Kind::TurnInterrupted)
        );
    }
}
