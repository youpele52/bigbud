//! Asks an installed program for its version, to prove that it still starts.

use crate::command::{Captured, Invocation, read};
use crate::context::Context;
use crate::protocol::{InstallationProof, ToolId};
use crate::version;
use std::path::Path;
use std::time::Duration;

/// Text before the version on the first line, which also proves which program answered.
fn banner(tool: ToolId) -> &'static str {
    match tool {
        ToolId::Codex => "codex-cli ",
        ToolId::Devin => "devin ",
        ToolId::Copilot => "GitHub Copilot CLI ",
        ToolId::MuseCode => "Muse Code ",
        ToolId::GitHubCli => "gh version ",
        ToolId::Tesseract => "tesseract ",
        ToolId::Poppler => "pdftotext version ",
        ToolId::OpenCode => "opencode ",
        ToolId::OhMyPi => "omp/",
        ToolId::ClaudeCode
        | ToolId::Pi
        | ToolId::Cursor
        | ToolId::Antigravity
        | ToolId::CliProxyApi
        | ToolId::Custom => "",
    }
}

/// The version `tool` reported in `text`.
fn reported_by(tool: ToolId, text: &str) -> Option<String> {
    reported(text, banner(tool)).or_else(|| {
        // Grok Build answers for Cursor's `agent` with `grok 2.0.25 (…) [unified]`.
        (tool == ToolId::Cursor)
            .then(|| reported(text, "grok "))
            .flatten()
    })
}

fn reported(text: &str, banner: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let word = line
        // Some packagings of the same program print only the number.
        .strip_prefix(banner)
        .or_else(|| (banner == "opencode ").then_some(line))?
        .split_ascii_whitespace()
        .next()?;
    let word = word.strip_prefix('v').unwrap_or(word);
    let word = word.strip_suffix('.').unwrap_or(word);
    version::is_token(word).then(|| word.to_owned())
}

fn ask(context: &Context, program: &Path, flag: &str, limit: Duration) -> Option<Captured> {
    let invocation = Invocation::new(program, &[flag]).env(&[
        ("LC_ALL", "C"),
        ("NO_COLOR", "1"),
        // A version question must not start an update in the background.
        ("DISABLE_AUTOUPDATER", "1"),
        ("MUSE_LOGIN", "0"),
    ]);
    read(&invocation, context, limit).ok()
}

pub(crate) fn version(
    context: &Context,
    tool: ToolId,
    program: &Path,
    limit: Duration,
) -> Option<String> {
    let output = ask(context, program, "--version", limit)?;
    if !output.status.success() {
        return None;
    }
    reported_by(tool, output.text().ok()?)
}

/// The first version-like word on the first line of a program bigbud does not know, such as
/// `ripgrep 14.1.0`, `ffmpeg version 7.1` or `jq-1.7.1`.
fn found(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    line.split(|letter: char| letter.is_whitespace() || matches!(letter, '(' | ')' | ',' | '/'))
        .filter_map(|word| {
            let start = word.find(|letter: char| letter.is_ascii_digit())?;
            let (name, number) = word.split_at_checked(start)?;
            let named = name.is_empty() || name.ends_with(['v', 'V', '-', '@']);
            let number = number.trim_end_matches(['.', ':', ';']);
            (named && number.contains('.') && version::is_token(number)).then(|| number.to_owned())
        })
        .next()
}

/// The version a program itself reports, also for programs without a `--version` option.
pub(crate) fn own_version(
    context: &Context,
    tool: ToolId,
    program: &Path,
    limit: Duration,
) -> Option<String> {
    let flag = match tool {
        ToolId::Custom => "--version",
        ToolId::Poppler => "-v",
        // Its help starts with its version.
        ToolId::CliProxyApi => "--help",
        _ => return version(context, tool, program, limit),
    };
    let output = ask(context, program, flag, limit)?;
    let ended = output.status.code();
    if ended != Some(0) && !(tool == ToolId::CliProxyApi && ended == Some(2)) {
        return None;
    }
    [&output.stdout, &output.stderr]
        .into_iter()
        .find_map(|text| found(&String::from_utf8_lossy(text)))
}

/// Whether the installed program starts and is the version its installer recorded.
pub(crate) fn healthy(context: &Context, proof: &InstallationProof) -> bool {
    let limit = context.limits.verify;
    let program = Path::new(&proof.launcher_path);
    let Some(expected) = proof.observed_version.as_deref() else {
        return false;
    };
    let expected = version::release(expected);
    match proof.tool {
        // It has no version flag. Showing its help proves that it loads and starts.
        ToolId::CliProxyApi => ask(context, program, "--help", limit).is_some_and(|output| {
            matches!(output.status.code(), Some(0 | 2))
                && [output.stdout, output.stderr]
                    .iter()
                    .any(|text| String::from_utf8_lossy(text).contains("-config"))
        }),
        ToolId::Poppler => ["pdftotext", "pdftoppm"].into_iter().all(|name| {
            let program = Path::new(&proof.canonical_target).with_file_name(name);
            ask(context, &program, "-v", limit).is_some_and(|output| {
                let text = String::from_utf8_lossy(&output.stderr);
                output.status.success()
                    && reported(&text, &format!("{name} version ")).as_deref() == Some(expected)
            })
        }),
        tool => version(context, tool, program, limit)
            .is_some_and(|actual| version::release(&actual) == expected),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_version_of_an_unknown_program() {
        for (line, expected) in [
            ("ripgrep 14.1.0 (rev e50df40a19)", Some("14.1.0")),
            ("ffmpeg version 7.1 Copyright (c) 2000-2024", Some("7.1")),
            ("jq-1.7.1", Some("1.7.1")),
            ("\nv22.3.0\n", Some("22.3.0")),
            ("uv 0.5.9 (Homebrew 2024-12-13)", Some("0.5.9")),
            (
                "CLIProxyAPI Version: 8.0.51, Commit: Homebrew, BuiltAt: 2026-11-01T17:07:10Z",
                Some("8.0.51"),
            ),
            ("pdftotext version 26.12.0", Some("26.12.0")),
            ("usage: tool [-v]", None),
            ("built 2024", None),
        ] {
            assert_eq!(found(line).as_deref(), expected, "{line}");
        }
    }

    #[test]
    fn reads_each_recorded_version_line() {
        for (tool, line, expected) in [
            (ToolId::Codex, "codex-cli 0.179.0\n", "0.179.0"),
            (ToolId::ClaudeCode, "2.1.354 (Claude Code)", "2.1.354"),
            (ToolId::Devin, "devin 3000.18.2 (abc123)", "3000.18.2"),
            (
                ToolId::Copilot,
                "GitHub Copilot CLI 1.0.69.\nmore",
                "1.0.69",
            ),
            (ToolId::OpenCode, "opencode v2.6.6", "2.6.6"),
            (ToolId::OhMyPi, "omp/1.4.0", "1.4.0"),
            (
                ToolId::MuseCode,
                "Muse Code 1.5.1 (1.5.1-R11278.1)",
                "1.5.1",
            ),
            (
                ToolId::GitHubCli,
                "gh version 2.104.0 (2026-10-01)",
                "2.104.0",
            ),
        ] {
            assert_eq!(reported(line, banner(tool)).as_deref(), Some(expected));
        }
        assert_eq!(reported("tesseract 5", banner(ToolId::GitHubCli)), None);
        for (line, expected) in [
            ("2026.11.22-e9042b2", Some("2026.11.22-e9042b2")),
            (
                "grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]",
                Some("2.0.25"),
            ),
            ("grok", None),
        ] {
            assert_eq!(
                reported_by(ToolId::Cursor, line).as_deref(),
                expected,
                "{line}"
            );
        }
        assert_eq!(reported("warning\ngh version 2.1.0", "gh version "), None);
    }
}
