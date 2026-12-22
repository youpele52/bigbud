use super::failure::Failure;
use super::journal::{Journal, now_ms, output_name};
use super::record::{Operation, Record, to_json};
use crate::context::Context;
use crate::protocol::{StepKind, StepResult, StepState};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// One running step's own place in the journal.
pub(super) struct Slot {
    pub context: Arc<Context>,
    pub journal: Arc<Journal>,
    pub operation_id: String,
    pub index: usize,
}

impl Slot {
    pub fn folder(&self) -> PathBuf {
        self.journal.folder(&self.operation_id)
    }

    /// The private folder a changing command starts in.
    pub fn work(&self) -> PathBuf {
        self.folder().join("work")
    }

    pub fn output(&self) -> PathBuf {
        self.folder().join(output_name(self.index))
    }

    pub fn operation(&self) -> Result<Operation, Failure> {
        self.journal
            .access()
            .load(&self.operation_id)?
            .ok_or_else(|| Failure::new("journal_unreadable"))
    }

    /// The user's own command, when that is what this step runs.
    pub fn typed_command(&self) -> Result<Option<String>, Failure> {
        let operation = self.operation()?;
        let record = operation
            .steps
            .get(self.index)
            .ok_or("journal_unreadable")?;
        Ok(record.input.installation.user_command.clone())
    }

    pub fn update(&self, change: impl FnOnce(&mut Record)) -> Result<(), &'static str> {
        let access = self.journal.access();
        let mut operation = access
            .load(&self.operation_id)?
            .ok_or("journal_unreadable")?;
        change(
            operation
                .steps
                .get_mut(self.index)
                .ok_or("journal_unreadable")?,
        );
        access.save(&operation)
    }

    /// Records "about to start" before anything changes. From here on the outcome counts as
    /// unknown until it is proven, and the same command is never started again.
    pub fn claim(&self, manager: Option<&str>) -> Result<(), Failure> {
        let access = self.journal.access();
        let mut operation = access
            .load(&self.operation_id)?
            .ok_or("journal_unreadable")?;
        // One manager can be known by a link and by the file behind it.
        let real = |path: &str| {
            Path::new(path)
                .canonicalize()
                .unwrap_or_else(|_| path.into())
        };
        let manager = manager.map(real);
        if access.other_running(&self.operation_id, |record| {
            record.input.kind != StepKind::RestartService
                && record.input.installation.manager_path.as_deref().map(real) == manager
        }) {
            return Err(Failure::new("installer_busy"));
        }
        operation
            .steps
            .get_mut(self.index)
            .ok_or("journal_unreadable")?
            .launched = true;
        access.save(&operation)?;
        Ok(())
    }

    pub fn finish(&self, result: Result<StepResult, Failure>) {
        let outcome = result.and_then(|result| Ok(to_json(&result)?));
        let written = self.update(|record| {
            record.finished_at_ms = Some(now_ms());
            match outcome {
                Ok(result) => {
                    record.state = StepState::Succeeded;
                    record.result = Some(result);
                }
                Err(failure) => {
                    record.state = StepState::Failed;
                    let stage = stage(record);
                    record.failure = Some(failure.at(stage));
                }
            }
        });
        // When a full disk refuses the result, the step becomes unknown below and is decided by
        // verification, exactly as after a crash.
        let _ = written;
        self.journal
            .access()
            .live
            .remove(&(self.operation_id.clone(), self.index));
    }
}

fn stage(record: &Record) -> &'static str {
    match record.input.kind {
        StepKind::Refresh => "refresh",
        StepKind::Preview => "preview",
        StepKind::Snapshot => "snapshot",
        // Nothing has changed yet.
        StepKind::Install if !record.launched => "preflight",
        StepKind::Install => "install",
        StepKind::Verify => "verify",
        StepKind::RestartService => "service_restart",
        StepKind::Restore => "restore",
    }
}
