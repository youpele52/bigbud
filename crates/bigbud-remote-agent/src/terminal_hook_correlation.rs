//! Correlate a single explicitly registered Claude session before publishing facts.
use super::terminal_hook_claude::{Event, Kind};
use std::collections::HashSet;

const MAX_TURNS: usize = 4096;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Correlated {
    Observed,
    Degraded,
    Started(u64),
    Finished(u64),
    Failed(u64),
    Interrupted(u64),
    ApprovalRequested(u64, u64),
    ApprovalResolved(u64, u64),
    QuestionRequested(u64, u64),
    QuestionResolved(u64, u64),
    Exited,
}

#[derive(Default)]
pub(crate) struct Correlation {
    session: Option<String>,
    seen: HashSet<String>,
    active: Option<(String, u64)>,
    /// The displayed request of the active prompt, and the last request ordinal.
    pending: Option<(u64, Kind)>,
    // PermissionRequest alone never raises attention. A mixed set is ambiguous because
    // Claude emits no tool_use_id on either the request or the displayed notification.
    question_candidate: bool,
    approval_candidate: bool,
    requests: u64,
    ended: bool,
}

impl Correlation {
    pub(crate) fn session_id(&self) -> Option<&str> {
        self.session.as_deref()
    }

    pub(crate) fn accept(&mut self, event: Event) -> Option<Correlated> {
        if self.ended {
            return None;
        }
        if event.kind == Kind::SessionStart {
            if self.session.is_none() {
                self.session = Some(event.session);
                return Some(Correlated::Observed);
            }
            return None;
        }
        if self.session.is_none() && event.kind == Kind::TurnFinished {
            // Completion-only sources (an untrusted hook set with Codex `notify`) bind on their
            // first explicit completion instead of a session start.
            self.session = Some(event.session.clone());
        }
        if self.session.as_deref() != Some(event.session.as_str()) {
            return None;
        }
        match event.kind {
            Kind::TurnStart => {
                // Keyless starts get a private ordinal key that no provider payload can carry.
                let prompt = event
                    .prompt
                    .unwrap_or_else(|| format!("#{}", self.seen.len() + 1));
                if self.seen.contains(&prompt) {
                    return None;
                }
                // Do not evict old prompt IDs and make a delayed start valid again.
                if self.seen.len() == MAX_TURNS {
                    self.active = None;
                    self.ended = true;
                    return Some(Correlated::Degraded);
                }
                self.seen.insert(prompt.clone());
                self.pending = None;
                let turn = u64::try_from(self.seen.len()).ok()?;
                self.question_candidate = false;
                self.approval_candidate = false;
                self.active = Some((prompt, turn));
                Some(Correlated::Started(turn))
            }
            Kind::TurnFinished if self.active.is_none() => {
                // Explicit completion of a turn whose start was not observed, once per turn key.
                // Keyless completions cannot be deduplicated and are dropped.
                let prompt = event.prompt?;
                if self.seen.contains(&prompt) || self.seen.len() == MAX_TURNS {
                    return None;
                }
                self.seen.insert(prompt);
                self.active = None;
                self.pending = None;
                Some(Correlated::Finished(u64::try_from(self.seen.len()).ok()?))
            }
            Kind::TurnInterrupted => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                self.active = None;
                self.pending = None;
                Some(Correlated::Interrupted(turn))
            }
            Kind::TurnFinished | Kind::TurnFailed => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                self.active = None;
                self.pending = None;
                if event.kind == Kind::TurnFinished {
                    Some(Correlated::Finished(turn))
                } else {
                    Some(Correlated::Failed(turn))
                }
            }
            Kind::ClaudeQuestionCandidate | Kind::ClaudeApprovalCandidate => {
                self.active_turn(Some(event.prompt.as_deref()?))?;
                if event.kind == Kind::ClaudeQuestionCandidate {
                    self.question_candidate = true;
                } else {
                    self.approval_candidate = true;
                }
                None
            }
            Kind::ApprovalShown | Kind::QuestionShown => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                if self.pending.is_some() {
                    return None;
                }
                // Never replay an ambiguous display: the tool that finishes may own it.
                // Only a fresh notification can verify the remaining candidate.
                if self.question_candidate && self.approval_candidate {
                    return None;
                }
                self.requests = self.requests.checked_add(1)?;
                let (done, request) =
                    if event.kind == Kind::QuestionShown || self.question_candidate {
                        (
                            Kind::QuestionDone,
                            Correlated::QuestionRequested(turn, self.requests),
                        )
                    } else {
                        (
                            Kind::ToolDone,
                            Correlated::ApprovalRequested(turn, self.requests),
                        )
                    };
                self.pending = Some((self.requests, done));
                Some(request)
            }
            // A sibling tool finishing must not dismiss a displayed question.
            Kind::ToolDone | Kind::QuestionDone => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                if event.kind == Kind::QuestionDone {
                    self.question_candidate = false;
                } else {
                    self.approval_candidate = false;
                }
                let (request, expected) = self.pending.as_ref()?;
                if *expected != event.kind {
                    return None;
                }
                let request = *request;
                self.pending = None;
                Some(if event.kind == Kind::QuestionDone {
                    Correlated::QuestionResolved(turn, request)
                } else {
                    Correlated::ApprovalResolved(turn, request)
                })
            }
            Kind::SessionEnd => {
                self.ended = true;
                self.active = None;
                self.pending = None;
                Some(Correlated::Exited)
            }
            Kind::SessionStart => None,
        }
    }
}

impl Correlation {
    /// A keyed event must match the active turn's key; a keyless event binds to the single
    /// active turn, which only a keyless (ordinal) start can have opened.
    fn active_turn(&self, prompt: Option<&str>) -> Option<u64> {
        let (active, turn) = self.active.as_ref()?;
        match prompt {
            Some(prompt) => (prompt == active).then_some(*turn),
            None => active.starts_with('#').then_some(*turn),
        }
    }
}

impl From<Correlated> for bigbud_terminal::hooks::Fact {
    fn from(event: Correlated) -> Self {
        match event {
            Correlated::Observed => Self::Observed,
            Correlated::Degraded => Self::Degraded,
            Correlated::Started(turn) => Self::Started { turn },
            Correlated::Finished(turn) => Self::Completed { turn },
            Correlated::Failed(turn) => Self::Failed { turn },
            Correlated::Interrupted(turn) => Self::Interrupted { turn },
            Correlated::QuestionRequested(turn, request) => {
                Self::QuestionRequested { turn, request }
            }
            Correlated::QuestionResolved(turn, request) => Self::QuestionResolved { turn, request },
            Correlated::ApprovalRequested(turn, request) => {
                Self::ApprovalRequested { turn, request }
            }
            Correlated::ApprovalResolved(turn, request) => Self::ApprovalResolved { turn, request },
            Correlated::Exited => Self::Exited,
        }
    }
}

#[cfg(test)]
#[path = "terminal_hook_correlation.tests.rs"]
mod tests;
