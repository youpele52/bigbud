use super::failure::Failure;
use super::snapshot::Copied;
use crate::protocol::{
    StepFailure, StepInput, StepKind, StepResult, StepState, StepStatus, ToolId,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One started step. `launched` is written before a changing command starts.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Record {
    pub attempt: u32,
    pub state: StepState,
    pub launched: bool,
    pub started_at_ms: u64,
    pub finished_at_ms: Option<u64>,
    pub process: Option<Process>,
    pub input: StepInput,
    /// Other global packages before the installer ran.
    pub others: Option<BTreeMap<String, String>>,
    pub copied: Option<Vec<Copied>>,
    /// Kept as JSON: the untagged result needs its step kind to be read back.
    pub result: Option<serde_json::Value>,
    pub failure: Option<StepFailure>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Process {
    pub pid: u32,
    /// Missing when the process ended before it could be read. It then matches nothing.
    pub start_time: Option<u64>,
}

impl Process {
    pub fn alive(self) -> bool {
        self.start_time.is_some()
            && bigbud_system::process_usage::start_time(self.pid) == self.start_time
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Operation {
    pub operation_id: String,
    pub steps: Vec<Record>,
}

impl Record {
    pub fn new(attempt: u32, input: StepInput, now: u64) -> Self {
        Self {
            attempt,
            state: StepState::Running,
            launched: false,
            started_at_ms: now,
            finished_at_ms: None,
            process: None,
            input,
            others: None,
            copied: None,
            result: None,
            failure: None,
        }
    }

    pub fn is(&self, kind: StepKind) -> bool {
        self.input.kind == kind
    }

    pub fn succeeded(&self, kind: StepKind) -> bool {
        self.is(kind) && self.state == StepState::Succeeded
    }

    /// The worker ended during this step. An installer that never started changed nothing, so
    /// only that case is certain.
    pub fn interrupt(&mut self) {
        if self.is(StepKind::Install) && !self.launched {
            self.state = StepState::Failed;
            self.failure = Some(Failure::new("interrupted").at("preflight"));
        } else {
            self.state = StepState::Unknown;
        }
    }

    /// Steps whose installer must never be started a second time in one operation.
    pub fn runs_once(&self) -> bool {
        matches!(
            self.input.kind,
            StepKind::Refresh | StepKind::Install | StepKind::Restore
        )
    }
}

impl Operation {
    pub fn last(&self, matches: impl Fn(&Record) -> bool) -> Option<&Record> {
        self.steps.iter().rev().find(|record| matches(record))
    }

    pub fn tool(&self) -> Option<ToolId> {
        Some(self.steps.first()?.input.installation.tool)
    }

    pub fn last_active_ms(&self) -> u64 {
        self.steps
            .iter()
            .map(|record| record.finished_at_ms.unwrap_or(record.started_at_ms))
            .max()
            .unwrap_or_default()
    }

    pub fn status(&self, record: &Record) -> StepStatus {
        StepStatus {
            operation_id: self.operation_id.clone(),
            step: Some(record.input.kind),
            attempt: record.attempt,
            state: record.state,
            started_at_ms: Some(record.started_at_ms),
            result: record.result.clone(),
            failure: record.failure.clone(),
        }
    }
}

pub(super) fn absent(operation_id: &str) -> StepStatus {
    StepStatus {
        operation_id: operation_id.to_owned(),
        step: None,
        attempt: 0,
        state: StepState::Absent,
        started_at_ms: None,
        result: None,
        failure: None,
    }
}

pub(super) fn to_json(result: &StepResult) -> Result<serde_json::Value, &'static str> {
    serde_json::to_value(result).map_err(|_| "journal_unwritable")
}
