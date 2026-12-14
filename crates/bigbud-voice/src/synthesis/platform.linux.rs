use serde_json::{Value, json};
use std::{
    io::{self, Write},
    os::unix::process::CommandExt,
    process::{Command, Stdio},
};

unsafe extern "C" {
    fn prctl(option: i32, ...) -> i32;
    fn getppid() -> i32;
}

fn engine() -> Command {
    let mut command = Command::new("/usr/bin/espeak-ng");
    let parent = std::process::id();
    // SAFETY: Only async-signal-safe syscalls run after fork. PR_SET_PDEATHSIG
    // takes an unsigned long and the parent check covers death before prctl.
    unsafe {
        command.pre_exec(move || {
            if prctl(1, 9usize, 0usize, 0usize, 0usize) != 0 {
                return Err(io::Error::last_os_error());
            }
            if getppid() as u32 != parent {
                return Err(io::Error::from_raw_os_error(32));
            }
            Ok(())
        });
    }
    command.stderr(Stdio::null());
    command
}

fn voice_list(output: &str) -> Vec<Value> {
    output
        .lines()
        .filter_map(|line| {
            let fields = line.split_whitespace().collect::<Vec<_>>();
            if fields.len() < 5 || fields[0].parse::<u32>().is_err() {
                return None;
            }
            Some(json!({"id":fields[4],"name":fields[3].replace('_'," "),"language":fields[1]}))
        })
        .take(512)
        .collect()
}

pub(super) fn voices() -> Vec<Value> {
    match engine().arg("--voices").stdin(Stdio::null()).output() {
        Ok(output) if output.status.success() => {
            voice_list(&String::from_utf8_lossy(&output.stdout))
        }
        _ => Vec::new(),
    }
}

pub(super) fn speak(
    voice: Option<&str>,
    language: &str,
    text: &str,
    rate: f32,
) -> Result<(), String> {
    let available = voices();
    let selected = match voice {
        Some(id) => available.iter().find(|v| v["id"] == id),
        None => available
            .iter()
            .find(|v| {
                v["language"]
                    .as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case(language))
            })
            .or_else(|| {
                available.iter().find(|v| {
                    v["language"]
                        .as_str()
                        .is_some_and(|s| s.split('-').next() == language.split('-').next())
                })
            }),
    }
    .and_then(|v| v["id"].as_str())
    .ok_or("Installed voice unavailable")?;
    let speed = (175.0 * rate).round().clamp(80.0, 450.0) as u16;
    let mut child = engine()
        .args(["--stdin", "-v", selected, "-s", &speed.to_string()])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|_| "Speech engine unavailable")?;
    let written = child
        .stdin
        .take()
        .is_some_and(|mut stdin| stdin.write_all(text.as_bytes()).is_ok());
    if !written {
        let _killed = child.kill();
    }
    let status = child.wait().map_err(|_| "Speech engine stopped")?;
    if written && status.success() {
        Ok(())
    } else {
        Err("Speech failed".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_installed_voice_identifiers() {
        let list = voice_list(
            "Pty Language Age/Gender VoiceName File\n 5 en-us --/M English_US gmw/en-US",
        );
        assert_eq!(
            list,
            [json!({"id":"gmw/en-US","name":"English US","language":"en-us"})]
        );
    }
    #[test]
    fn parent_guard_allows_a_live_parent() {
        if std::path::Path::new("/usr/bin/espeak-ng").is_file() {
            assert!(
                engine()
                    .arg("--version")
                    .output()
                    .is_ok_and(|o| o.status.success())
            );
        }
    }
}
