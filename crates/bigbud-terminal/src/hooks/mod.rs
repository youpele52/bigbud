//! Disposable pane observations. Provider-specific payloads and product state do not enter here.

pub mod frame;
pub mod local_socket;
pub mod managed_remote;

pub mod ingress;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Unknown,
    Idle,
    Working,
    NeedsApproval,
    NeedsInput,
    Finished,
    Error,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Fact {
    Observed,
    Degraded,
    Started { turn: u64 },
    ApprovalRequested { turn: u64, request: u64 },
    ApprovalResolved { turn: u64, request: u64 },
    QuestionRequested { turn: u64, request: u64 },
    QuestionResolved { turn: u64, request: u64 },
    Completed { turn: u64 },
    Failed { turn: u64 },
    Interrupted { turn: u64 },
    Exited,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub revision: u64,
    pub status: Status,
}

/// The owner creates one observation per verified launch and discards it on replacement.
/// Turn numbers are causal ordinals supplied by a qualified adapter, not arrival timestamps.
pub struct Observation {
    launch: u64,
    completion_only: bool,
    turn: Option<u64>,
    pending_request: Option<u64>,
    last_request: Option<u64>,
    exited: bool,
    snapshot: Snapshot,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Update {
    pub snapshot: Snapshot,
    /// A live edge, never present in a recovery snapshot.
    pub completed_turn: Option<u64>,
}

impl Observation {
    pub fn new(launch: u64) -> Self {
        Self::with_mode(launch, false)
    }

    /// Only use this for a launch whose adapter can correlate completion without start.
    pub fn completion_only(launch: u64) -> Self {
        Self::with_mode(launch, true)
    }

    fn with_mode(launch: u64, completion_only: bool) -> Self {
        Self {
            launch,
            completion_only,
            turn: None,
            pending_request: None,
            last_request: None,
            exited: false,
            snapshot: Snapshot {
                revision: 0,
                status: Status::Unknown,
            },
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snapshot
    }

    pub fn apply(&mut self, launch: u64, fact: Fact) -> Option<Update> {
        if self.exited || self.launch != launch {
            return None;
        }
        let revision = self.snapshot.revision.checked_add(1)?;
        let mut completed_turn = None;
        let status = match fact {
            Fact::Degraded => {
                self.exited = true;
                self.pending_request = None;
                Status::Unknown
            }
            Fact::Observed if self.snapshot.revision == 0 => Status::Idle,
            Fact::Completed { turn }
                if self.completion_only && self.turn.is_none_or(|previous| turn > previous) =>
            {
                self.turn = Some(turn);
                completed_turn = Some(turn);
                Status::Finished
            }
            Fact::Exited if self.completion_only => {
                self.exited = true;
                Status::Unknown
            }
            _ if self.completion_only => return None,
            Fact::Started { turn } if self.turn.is_none_or(|previous| turn > previous) => {
                self.turn = Some(turn);
                self.pending_request = None;
                self.last_request = None;
                Status::Working
            }
            Fact::ApprovalRequested { turn, request }
            | Fact::QuestionRequested { turn, request }
                if self.active(turn)
                    && self.last_request.is_none_or(|previous| request > previous) =>
            {
                self.last_request = Some(request);
                self.pending_request = Some(request);
                if matches!(fact, Fact::QuestionRequested { .. }) {
                    Status::NeedsInput
                } else {
                    Status::NeedsApproval
                }
            }
            Fact::ApprovalResolved { turn, request } | Fact::QuestionResolved { turn, request }
                if self.active(turn)
                    && self.pending_request == Some(request)
                    && matches!(fact, Fact::QuestionResolved { .. })
                        == (self.snapshot.status == Status::NeedsInput) =>
            {
                self.pending_request = None;
                Status::Working
            }
            Fact::Completed { turn } if self.active(turn) => {
                self.pending_request = None;
                completed_turn = Some(turn);
                Status::Finished
            }
            // Explicit completion of a newer turn whose start the adapter could not observe.
            Fact::Completed { turn }
                if !self.active_any() && self.turn.is_none_or(|previous| turn > previous) =>
            {
                self.turn = Some(turn);
                self.pending_request = None;
                completed_turn = Some(turn);
                Status::Finished
            }
            Fact::Failed { turn } if self.active(turn) => {
                self.pending_request = None;
                Status::Error
            }
            Fact::Interrupted { turn } if self.active(turn) => {
                self.pending_request = None;
                Status::Idle
            }
            Fact::Exited => {
                self.exited = true;
                self.pending_request = None;
                Status::Unknown
            }
            _ => return None,
        };
        self.snapshot = Snapshot { revision, status };
        Some(Update {
            snapshot: self.snapshot,
            completed_turn,
        })
    }

    fn active_any(&self) -> bool {
        matches!(
            self.snapshot.status,
            Status::Working | Status::NeedsApproval | Status::NeedsInput
        )
    }

    fn active(&self, turn: u64) -> bool {
        self.turn == Some(turn) && self.active_any()
    }
}

#[cfg(test)]
#[path = "observation.tests.rs"]
mod tests;
