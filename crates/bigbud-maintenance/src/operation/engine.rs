use super::journal::{Journal, now_ms};
use super::record::{Record, absent};
use super::slot::Slot;
use super::steps;
use crate::context::Context;
use crate::protocol::{BeginInput, StepState, StepStatus};
use std::path::Path;
use std::sync::Arc;
use std::thread;

/// Reruns of safe steps are few. This only stops a loop from filling the disk.
const MAX_STEPS: usize = 64;
const MAX_ID: usize = 128;

/// Accepts steps and answers questions about them. A step runs on its own thread, and a
/// changing command in its own process, which keeps running when this worker ends.
pub struct Engine {
    context: Arc<Context>,
    journal: Arc<Journal>,
}

impl Engine {
    /// Takes the directory for this worker alone and removes entries older than 30 days.
    pub fn open(state: &Path, context: Arc<Context>) -> Result<Self, &'static str> {
        Ok(Self {
            context,
            journal: Arc::new(Journal::open(state)?),
        })
    }

    /// Records the step and returns at once. Asking again returns the existing record.
    pub(crate) fn begin(&self, input: BeginInput) -> Result<StepStatus, &'static str> {
        let id = input.operation_id;
        if id.trim().is_empty() || id.len() > MAX_ID || input.attempt == 0 {
            return Err("invalid_step");
        }
        let mut access = self.journal.access();
        let mut operation = access
            .load(&id)?
            .unwrap_or_else(|| super::record::Operation {
                operation_id: id.clone(),
                steps: Vec::new(),
            });
        let record = Record::new(input.attempt, input.step, now_ms());
        let kind = record.input.kind;
        let known = operation.last(|known| {
            known.is(kind)
                && (known.attempt == input.attempt || (known.runs_once() && known.launched))
        });
        if let Some(known) = known {
            return Ok(operation.status(known));
        }
        if operation
            .last(|known| known.state == StepState::Running)
            .is_some()
        {
            return Err("operation_running");
        }
        if operation
            .tool()
            .is_some_and(|tool| tool != record.input.installation.tool)
            || operation.steps.len() >= MAX_STEPS
        {
            return Err("invalid_step");
        }
        let status = operation.status(&record);
        let step = record.input.clone();
        let index = operation.steps.len();
        operation.steps.push(record);
        access.save(&operation)?;
        access.live.insert((id.clone(), index));
        drop(access);
        let slot = Slot {
            context: Arc::clone(&self.context),
            journal: Arc::clone(&self.journal),
            operation_id: id.clone(),
            index,
        };
        let started = thread::Builder::new()
            .name("maintenance-step".to_owned())
            .spawn(move || slot.finish(steps::run(&slot, &step)));
        if started.is_err() {
            // Nothing ran. The record settles as unknown and may be tried again.
            self.journal.access().live.remove(&(id, index));
            return Err("step_not_started");
        }
        Ok(status)
    }

    pub(crate) fn status(&self, operation_id: &str) -> Result<StepStatus, &'static str> {
        let operation = self.journal.access().load(operation_id)?;
        Ok(operation
            .as_ref()
            .and_then(|operation| Some(operation.status(operation.steps.last()?)))
            .unwrap_or_else(|| absent(operation_id)))
    }

    /// The server has stored the outcome. Files kept for a repair can be removed later.
    pub(crate) fn acknowledge(
        &self,
        operation_id: &str,
        purge_output: bool,
        purge_snapshot: bool,
    ) -> Result<(), &'static str> {
        let access = self.journal.access();
        match access.load(operation_id)? {
            Some(operation) => access.purge(&operation, purge_output, purge_snapshot),
            None => Ok(()),
        }
    }
}
