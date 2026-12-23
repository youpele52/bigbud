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
    Exited,
}

#[derive(Default)]
pub(crate) struct Correlation {
    session: Option<String>,
    seen: HashSet<String>,
    active: Option<(String, u64)>,
    /// The displayed approval of the active prompt, and the last request ordinal.
    approval: Option<u64>,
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
                self.approval = None;
                let turn = u64::try_from(self.seen.len()).ok()?;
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
                self.approval = None;
                Some(Correlated::Finished(u64::try_from(self.seen.len()).ok()?))
            }
            Kind::TurnInterrupted => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                self.active = None;
                self.approval = None;
                Some(Correlated::Interrupted(turn))
            }
            Kind::TurnFinished | Kind::TurnFailed => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                self.active = None;
                self.approval = None;
                if event.kind == Kind::TurnFinished {
                    Some(Correlated::Finished(turn))
                } else {
                    Some(Correlated::Failed(turn))
                }
            }
            Kind::ApprovalShown => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                if self.approval.is_some() {
                    return None;
                }
                self.requests = self.requests.checked_add(1)?;
                self.approval = Some(self.requests);
                Some(Correlated::ApprovalRequested(turn, self.requests))
            }
            // Claude reports no tool identity on the dialog, so a same-prompt tool end clears it.
            Kind::ToolDone => {
                let turn = self.active_turn(event.prompt.as_deref())?;
                let request = self.approval.take()?;
                Some(Correlated::ApprovalResolved(turn, request))
            }
            Kind::SessionEnd => {
                self.ended = true;
                self.active = None;
                self.approval = None;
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
