//! Puts back a single program file that bigbud copied and that no longer starts.

use super::failure::Failure;
use super::journal::SNAPSHOT;
use super::slot::Slot;
use crate::evidence::digest_file;
use crate::probe;
use crate::protocol::{InstallationProof, StepKind, StepResult, StepState};
use crate::vendor::single_binary;
use crate::version::release;
use std::fs;
use std::path::Path;

pub(super) fn run(slot: &Slot, before: &InstallationProof) -> Result<StepResult, Failure> {
    if !single_binary(before) {
        return Err(Failure::new("restore_unsupported"));
    }
    let operation = slot.operation()?;
    let install = operation
        .last(|record| record.is(StepKind::Install) && record.launched)
        .ok_or("restore_unsupported")?;
    // Without a recorded process there is no proof that the installer has ended.
    if install.state == StepState::Running
        || (install.state == StepState::Unknown && install.process.is_none())
    {
        return Err(Failure::new("installer_busy"));
    }
    let copied = operation
        .last(|record| record.succeeded(StepKind::Snapshot))
        .and_then(|record| record.copied.as_deref()?.first())
        .ok_or("restore_unsupported")?;
    let launcher = Path::new(&before.launcher_path);
    let (context, limit) = (&slot.context, slot.context.limits.verify);
    if probe::version(context, before.tool, launcher, limit).is_some() {
        return Err(Failure::new("still_works"));
    }
    let copy = slot.folder().join(SNAPSHOT).join(&copied.name);
    let failed = |_| Failure::new("restore_failed");
    let expected = copied.digest.as_deref().ok_or("restore_failed")?;
    if copied.from != launcher || digest_file(&copy).map_err(failed)? != expected {
        return Err(Failure::new("restore_failed"));
    }
    let next = launcher.with_file_name(format!(".bigbud-restore-{}", std::process::id()));
    let staged = fs::copy(&copy, &next)
        .and_then(|_| fs::File::open(&next)?.sync_all())
        .map_err(failed)
        .and_then(|()| slot.claim(before.manager_path.as_deref()))
        // Replaces the file whole: a program is never left half written.
        .and_then(|()| fs::rename(&next, launcher).map_err(failed));
    if let Err(failure) = staged {
        // Our own temporary file; the installed one is untouched.
        let _ = fs::remove_file(&next);
        return Err(failure);
    }
    let version = probe::version(context, before.tool, launcher, limit).ok_or("restore_failed")?;
    if before.observed_version.as_deref().map(release) != Some(release(&version)) {
        return Err(Failure::new("restore_failed"));
    }
    Ok(StepResult::Restore { version })
}
