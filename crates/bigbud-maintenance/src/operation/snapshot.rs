//! Keeps the old version before it is replaced.

use super::failure::Failure;
use super::journal::{SNAPSHOT, private_folder};
use super::slot::Slot;
use crate::evidence::digest_file;
use crate::packages::package_root;
use crate::protocol::{InstallationProof, InstallerKind, KeptCopy, UpdateStyle};
use crate::vendor;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Far deeper than any real package; stops a cycle on an unusual filesystem.
const MAX_DEPTH: usize = 64;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Copied {
    pub from: PathBuf,
    /// Relative to the snapshot folder.
    pub name: String,
    /// Only for a single file, which bigbud may put back.
    pub digest: Option<String>,
}

pub(super) fn kept(proof: &InstallationProof) -> KeptCopy {
    match proof.installer {
        // Cleanup is off, so Homebrew leaves the old version folder in place.
        InstallerKind::HomebrewFormula => KeptCopy::VersionFolder,
        InstallerKind::Native if proof.update_style == Some(UpdateStyle::SideBySide) => {
            KeptCopy::VersionFolder
        }
        // Only the user knows which files their own command replaces.
        InstallerKind::UserCommand | InstallerKind::Unsupported => KeptCopy::None,
        _ => KeptCopy::Copy,
    }
}

fn sources(proof: &InstallationProof) -> Result<Vec<PathBuf>, Failure> {
    let missing = || Failure::new("snapshot_failed");
    match proof.installer {
        InstallerKind::HomebrewCask => {
            let root = Path::new(proof.prefix.as_deref().ok_or_else(missing)?)
                .join("Caskroom")
                .join(proof.package_id.as_deref().ok_or_else(missing)?);
            let version = proof.observed_version.as_deref().ok_or_else(missing)?;
            Ok(vec![root.join(version), root.join(".metadata")])
        }
        InstallerKind::Native => Ok(vendor::files(proof)),
        _ => Ok(vec![package_root(proof).ok_or_else(missing)?]),
    }
}

pub(super) fn take(slot: &Slot, proof: &InstallationProof) -> Result<KeptCopy, Failure> {
    let kept = kept(proof);
    if kept != KeptCopy::Copy {
        return Ok(kept);
    }
    let folder = slot.folder().join(SNAPSHOT);
    // Left over from a snapshot that did not finish. The installation is still untouched.
    if folder.symlink_metadata().is_ok() {
        fs::remove_dir_all(&folder).map_err(|_| Failure::new("snapshot_failed"))?;
    }
    let copied = sources(proof)?
        .into_iter()
        .enumerate()
        .map(|(index, from)| copy_one(&folder, index, from))
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(|_| Failure::new("snapshot_failed"))?;
    slot.update(|record| record.copied = Some(copied))?;
    Ok(kept)
}

fn copy_one(folder: &Path, index: usize, from: PathBuf) -> std::io::Result<Copied> {
    private_folder(folder)?;
    let name = format!("{index}");
    let to = folder.join(&name);
    let single = from.symlink_metadata()?.is_file();
    copy(&from, &to, 0)?;
    let digest = if single {
        let digest = digest_file(&to)?;
        if digest != digest_file(&from)? {
            return Err(std::io::Error::other("the copy differs"));
        }
        fs::File::open(&to)?.sync_all()?;
        Some(digest)
    } else {
        None
    };
    Ok(Copied { from, name, digest })
}

fn copy(from: &Path, to: &Path, depth: usize) -> std::io::Result<()> {
    let info = from.symlink_metadata()?;
    if info.is_symlink() {
        // Kept as a link. Following it could copy files from outside the installation.
        return link(&fs::read_link(from)?, to);
    }
    if info.is_file() {
        return fs::copy(from, to).map(|_| ());
    }
    if !info.is_dir() || depth >= MAX_DEPTH {
        return Err(std::io::Error::other("not a copyable file"));
    }
    private_folder(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        copy(&entry.path(), &to.join(entry.file_name()), depth + 1)?;
    }
    Ok(())
}

#[cfg(unix)]
fn link(target: &Path, to: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, to)
}

#[cfg(not(unix))]
fn link(_target: &Path, _to: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("links are not copied here"))
}
