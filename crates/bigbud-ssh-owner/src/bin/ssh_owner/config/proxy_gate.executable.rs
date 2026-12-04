//! The executable an approved command names: the owner resolves the first
//! word itself (an absolute path, or a bare name on the fixed search list),
//! canonicalises it and hashes the regular file it names. The file must not be
//! group- or world-writable and is at most 64 MiB.

use super::{ErrorCode, UNSUPPORTED};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};

/// The owner's fixed search list for a bare first word, system first. It is
/// also the `PATH` an approved `Match exec` runs with.
pub(crate) const FIXED_SEARCH_PATH: &str =
    "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";
const MAX_EXECUTABLE: u64 = 64 * 1024 * 1024;

/// The first word of `text`: what `sh -c` would run, when it is a plain word.
fn first_word(text: &str) -> Result<(&str, &str), ErrorCode> {
    let text = text.trim_start_matches([' ', '\t']);
    let end = text.find([' ', '\t']).unwrap_or(text.len());
    let (word, rest) = text.split_at(end);
    // Quoting, expansion, assignment, redirection or an operator in the first
    // word would make `sh` run something other than the file hashed here.
    let plain = !word.is_empty()
        && word.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'_' | b'-' | b'+' | b',')
        });
    if !plain || matches!(word, "exec" | "command" | "env" | "." | "..") {
        return Err(UNSUPPORTED);
    }
    Ok((word, rest))
}

/// The canonical absolute executable and its SHA-256.
pub(super) fn resolve(text: &str) -> Result<(PathBuf, [u8; 32]), ErrorCode> {
    let (word, _) = first_word(text)?;
    let named = if word.contains('/') {
        let path = Path::new(word);
        if !path.is_absolute()
            || !path
                .components()
                .all(|part| matches!(part, Component::RootDir | Component::Normal(_)))
        {
            return Err(UNSUPPORTED);
        }
        path.to_path_buf()
    } else {
        FIXED_SEARCH_PATH
            .split(':')
            .map(|entry| Path::new(entry).join(word))
            .find(|candidate| fs::metadata(candidate).is_ok_and(|meta| meta.is_file()))
            .ok_or(ErrorCode::RouteUnavailable)?
    };
    let path = fs::canonicalize(&named).map_err(|_| ErrorCode::RouteUnavailable)?;
    Ok((path.clone(), hash(&path)?))
}

/// `text` with its first word replaced by the resolved absolute executable.
pub(super) fn substitute(text: &str, path: &Path) -> Result<String, ErrorCode> {
    let (_, rest) = first_word(text)?;
    let path = path.to_str().ok_or(UNSUPPORTED)?;
    if !path.bytes().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'_' | b'-' | b'+')
    }) {
        return Err(UNSUPPORTED);
    }
    Ok(format!("{path}{rest}"))
}

fn hash(path: &Path) -> Result<[u8; 32], ErrorCode> {
    let unavailable = |_| ErrorCode::RouteUnavailable;
    let before = fs::symlink_metadata(path).map_err(unavailable)?;
    if !before.file_type().is_file()
        || before.mode() & 0o022 != 0
        || before.mode() & 0o111 == 0
        || before.len() > MAX_EXECUTABLE
    {
        return Err(ErrorCode::RouteUnavailable);
    }
    let mut file = File::open(path).map_err(unavailable)?;
    let opened = file.metadata().map_err(unavailable)?;
    if opened.dev() != before.dev() || opened.ino() != before.ino() {
        return Err(ErrorCode::RouteUnavailable);
    }
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    let mut total = 0_u64;
    loop {
        let read = file.read(&mut buffer).map_err(unavailable)?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > MAX_EXECUTABLE {
            return Err(ErrorCode::RouteUnavailable);
        }
        digest.update(buffer.get(..read).ok_or(ErrorCode::RouteUnavailable)?);
    }
    if total != before.len() {
        return Err(ErrorCode::RouteUnavailable);
    }
    Ok(digest.finalize().into())
}
