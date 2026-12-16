#[path = "catalog.discovery.model.rs"]
mod model;
pub(crate) use model::language_hint;
pub use model::model_description;
#[cfg(test)]
pub(crate) use model::{language_hint_in, model_description_in};

use crate::artifacts::ARTIFACTS;
use crate::catalog::{Artifact, VerificationError, verify};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_DEPTH: usize = 6;
const MAX_ENTRIES: usize = 10_000;

#[derive(Clone, Debug)]
pub struct FoundArtifact {
    pub artifact: &'static Artifact,
    pub path: PathBuf,
    pub external: bool,
}

pub(crate) fn partial_path(root: &Path, artifact: &Artifact) -> PathBuf {
    root.join(format!("{}.{}.partial", artifact.id, artifact.sha256))
}

pub fn model_path(root: &Path, artifact: &Artifact) -> PathBuf {
    let extension = if artifact.filename.ends_with(".bin") {
        "bin"
    } else {
        "gguf"
    };
    root.join(format!("{}.{}", artifact.id, extension))
}

pub fn metadata(artifact: &Artifact, found: Option<&FoundArtifact>) -> Value {
    let profile = artifact.metadata;
    json!({
        "id": artifact.id,
        "name": profile.name,
        "bytes": artifact.bytes,
        "sha256": artifact.sha256,
        "filename": artifact.filename,
        "repository": artifact.repository,
        "revision": artifact.revision,
        "languages": profile.languages,
        "live": profile.live,
        "installed": found.is_some(),
        "external": found.is_some_and(|candidate| candidate.external),
        "license": profile.license,
    })
}

pub fn scan(
    managed_root: &Path,
    approved_roots: &[String],
) -> Result<HashMap<&'static str, FoundArtifact>, ScanError> {
    scan_for(managed_root, approved_roots, false)
}

pub(crate) fn scan_for(
    managed_root: &Path,
    approved_roots: &[String],
    detector_only: bool,
) -> Result<HashMap<&'static str, FoundArtifact>, ScanError> {
    let mut found = HashMap::new();
    let canonical_managed_root = fs::canonicalize(managed_root).ok();
    for artifact in ARTIFACTS
        .iter()
        .filter(|a| !detector_only || a.is_detector())
    {
        let managed = model_path(managed_root, artifact);
        if verified_match(&managed, artifact).is_some() {
            found.insert(
                artifact.id,
                FoundArtifact {
                    artifact,
                    path: canonical_managed_root
                        .as_ref()
                        .map_or(managed, |root| model_path(root, artifact)),
                    external: false,
                },
            );
        }
    }
    let mut remaining = MAX_ENTRIES;
    let mut roots = Vec::new();
    for root in approved_roots {
        let path = PathBuf::from(root);
        if !path.is_absolute() {
            continue;
        }
        let Ok(canonical_root) = fs::canonicalize(&path) else {
            continue;
        };
        if canonical_root.is_dir() && !roots.contains(&canonical_root) {
            roots.push(canonical_root);
        }
    }
    for canonical_root in roots {
        if detector_only && found.contains_key("speech-detector") {
            break;
        }
        scan_tree(
            detector_only,
            &canonical_root,
            &canonical_root,
            0,
            &mut remaining,
            &mut found,
            canonical_managed_root.as_deref(),
        );
    }
    Ok(found)
}

fn scan_tree(
    detector_only: bool,
    directory: &Path,
    scan_root: &Path,
    depth: usize,
    remaining: &mut usize,
    found: &mut HashMap<&'static str, FoundArtifact>,
    managed_root: Option<&Path>,
) {
    if depth > MAX_DEPTH || *remaining == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries {
        if *remaining == 0 {
            break;
        }
        *remaining = remaining.saturating_sub(1);
        let Ok(entry) = entry else {
            continue;
        };
        let path = entry.path();
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if (metadata.is_file() || metadata.file_type().is_symlink()) && is_hidden_or_partial(&path)
        {
            continue;
        }
        if metadata.file_type().is_symlink() {
            if let Some(target) = approved_snapshot_target(&path, scan_root) {
                inspect_candidate(detector_only, &target, managed_root, found);
            }
        } else if metadata.is_dir() {
            scan_tree(
                detector_only,
                &path,
                scan_root,
                depth + 1,
                remaining,
                found,
                managed_root,
            );
        } else if metadata.is_file() {
            if is_hex_manifest(&path) {
                inspect_manifest(detector_only, &path, scan_root, managed_root, found);
            } else {
                inspect_candidate(detector_only, &path, managed_root, found);
            }
        }
    }
}

fn is_hidden_or_partial(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with('.') || name.ends_with(".partial"))
}

fn is_hex_manifest(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension == "json")
        && path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .is_some_and(|stem| {
                stem.len() == 16 && stem.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
}

fn inspect_manifest(
    detector_only: bool,
    manifest: &Path,
    scan_root: &Path,
    managed_root: Option<&Path>,
    found: &mut HashMap<&'static str, FoundArtifact>,
) {
    use std::io::Read;
    let Ok(file) = fs::File::open(manifest) else {
        return;
    };
    let mut data = Vec::new();
    if file.take(65537).read_to_end(&mut data).is_err() || data.len() > 65536 {
        return;
    }
    let Ok(value) = serde_json::from_slice::<Value>(&data) else {
        return;
    };
    let Some(path) = value.get("path").and_then(Value::as_str).map(PathBuf::from) else {
        return;
    };
    let Some(digest) = value.get("sha256").and_then(Value::as_str) else {
        return;
    };
    let Some(bytes) = value.get("bytes").and_then(Value::as_u64) else {
        return;
    };
    if !path.is_absolute()
        || !path.starts_with(scan_root)
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        || digest.len() != 64
        || !digest.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return;
    }
    let Ok(target) = fs::canonicalize(path) else {
        return;
    };
    let Ok(root) = fs::canonicalize(scan_root) else {
        return;
    };
    if !target.starts_with(&root) || is_hidden_or_partial(&target) {
        return;
    }
    if let Some(artifact) = ARTIFACTS.iter().find(|artifact| {
        (!detector_only || artifact.is_detector())
            && artifact.bytes == bytes
            && artifact.sha256.eq_ignore_ascii_case(digest)
    }) && !found.contains_key(artifact.id)
        && fs::metadata(&target)
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() == artifact.bytes)
        && let Ok(verified) = verify(&target)
        && verified.id == artifact.id
    {
        let external = is_external(&target, artifact, managed_root);
        found.insert(
            artifact.id,
            FoundArtifact {
                artifact,
                path: target,
                external,
            },
        );
    }
}

fn inspect_candidate(
    detector_only: bool,
    path: &Path,
    managed_root: Option<&Path>,
    found: &mut HashMap<&'static str, FoundArtifact>,
) {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return;
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || is_hidden_or_partial(path)
        || !ARTIFACTS.iter().any(|candidate| {
            (!detector_only || candidate.is_detector()) && candidate.bytes == metadata.len()
        })
    {
        return;
    }
    if candidate_is_resolved(detector_only, path, metadata.len(), found) {
        return;
    }
    if let Ok(artifact) = verify(path)
        && (!detector_only || artifact.is_detector())
        && !found.contains_key(artifact.id)
    {
        found.insert(
            artifact.id,
            FoundArtifact {
                artifact,
                path: path.to_path_buf(),
                external: is_external(path, artifact, managed_root),
            },
        );
    }
}

fn candidate_is_resolved(
    detector_only: bool,
    path: &Path,
    bytes: u64,
    found: &HashMap<&'static str, FoundArtifact>,
) -> bool {
    found.values().any(|candidate| candidate.path == path)
        || ARTIFACTS
            .iter()
            .filter(|candidate| {
                (!detector_only || candidate.is_detector()) && candidate.bytes == bytes
            })
            .all(|candidate| found.contains_key(candidate.id))
}

fn is_external(path: &Path, artifact: &Artifact, managed_root: Option<&Path>) -> bool {
    let Some(root) = managed_root else {
        return true;
    };
    let Ok(canonical_path) = fs::canonicalize(path) else {
        return true;
    };
    canonical_path != model_path(root, artifact)
}

fn approved_snapshot_target(path: &Path, scan_root: &Path) -> Option<PathBuf> {
    let snapshots = path
        .ancestors()
        .find(|ancestor| ancestor.file_name().is_some_and(|name| name == "snapshots"))?;
    let repository_root = snapshots.parent()?;
    let canonical_repository = fs::canonicalize(repository_root).ok()?;
    let canonical_scan_root = fs::canonicalize(scan_root).ok()?;
    if !canonical_repository.starts_with(&canonical_scan_root) {
        return None;
    }
    let target = fs::canonicalize(path).ok()?;
    if !target.starts_with(&canonical_repository) || !target.starts_with(&canonical_scan_root) {
        return None;
    }
    fs::metadata(&target).ok()?.is_file().then_some(target)
}

fn verified_match(path: &Path, expected: &Artifact) -> Option<&'static Artifact> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() != expected.bytes
    {
        return None;
    }
    match verify(path) {
        Ok(actual) if actual.id == expected.id => Some(actual),
        Ok(_)
        | Err(
            VerificationError::Integrity
            | VerificationError::Unsupported
            | VerificationError::Read(_),
        ) => None,
    }
}

#[cfg(test)]
#[path = "catalog.discovery.test.rs"]
mod tests;

#[derive(Debug, thiserror::Error)]
pub enum ScanError {
    #[error("scan roots must be absolute paths")]
    InvalidRoot,
    #[error("scan could not safely read a directory")]
    Io(#[from] std::io::Error),
}
