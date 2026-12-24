use super::failure::Failure;
use crate::context::Context;
use crate::custom::hide_values;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// More than the report keeps, so redaction sees whole lines around the cut.
const TAIL_BYTES: u64 = 64 * 1024;

/// A private file, because an installer writing to a pipe would die with its reader.
pub(super) fn create(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// The end of the output, and whether the beginning was left out.
fn tail(path: &Path) -> std::io::Result<(String, bool)> {
    let mut file = File::open(path)?;
    let start = file.metadata()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    if start == 0 {
        return Ok((text.into_owned(), false));
    }
    // The first line may start in the middle of a secret that is no longer recognizable.
    let text = text
        .split_once(['\n', '\r'])
        .map(|(_, rest)| rest.to_owned())
        .unwrap_or_default();
    Ok((text, true))
}

/// Names the cause where the output makes it certain, and attaches the redacted output.
pub(super) fn explain(
    context: &Context,
    path: &Path,
    code: &'static str,
    exit_code: Option<i32>,
    typed: Option<&str>,
) -> Failure {
    let Ok((text, cut)) = tail(path) else {
        return Failure::exited(code, exit_code);
    };
    let text = typed.map_or(text.clone(), |command| hide_values(command, &text));
    let lower = text.to_ascii_lowercase();
    let any = |words: &[&str]| words.iter().any(|word| lower.contains(word));
    let code = if code != "installer_exit" {
        code
    } else if any(&["sign in", "signed out", "not logged in"]) {
        "sign_in_required"
    } else if any(&[
        "sudo: a password is required",
        "sudo: a terminal is required",
        "eacces: permission denied",
    ]) {
        "admin_required"
    } else {
        code
    };
    Failure::exited(code, exit_code)
        .with_output(context, &text)
        .cut(cut)
}
