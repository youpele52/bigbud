use crate::context::Context;
use crate::operation::Engine;
use crate::protocol::{
    Action, ErrorCode, FailureDecision, FailureEvidence, FailureInput, MaintenanceRequest,
    MaintenanceResponse, Outcome,
};
use crate::schedule::{evaluate_retry, evaluate_schedule};
use crate::{MAX_FRAME_BYTES, PROTOCOL_VERSION, route, usage};
use std::sync::Arc;

/// Answers one request at a time. Only a worker with a journal can change anything.
pub struct Worker {
    pub context: Arc<Context>,
    pub engine: Option<Engine>,
}

impl Worker {
    pub fn handle_request(
        &self,
        request: MaintenanceRequest,
        expected_owner_generation: u64,
    ) -> MaintenanceResponse {
        let request_id = request.request_id;
        let owner_generation = request.owner_generation;
        let outcome = if request.protocol_version != PROTOCOL_VERSION {
            error(
                ErrorCode::UnsupportedProtocol,
                "unsupported maintenance protocol version",
            )
        } else if request_id.is_empty() || request_id.len() > 128 {
            error(
                ErrorCode::InvalidRequest,
                "request_id must contain 1 to 128 bytes",
            )
        } else if owner_generation != expected_owner_generation {
            error(
                ErrorCode::StaleOwner,
                "owner generation does not match process generation",
            )
        } else {
            self.dispatch(request.action)
        };
        MaintenanceResponse {
            protocol_version: PROTOCOL_VERSION,
            request_id,
            owner_generation,
            outcome,
        }
    }

    pub fn handle_frame(
        &self,
        frame: &[u8],
        expected_owner_generation: u64,
    ) -> Result<Vec<u8>, &'static str> {
        if frame.len() > MAX_FRAME_BYTES {
            return Err("request frame exceeds the configured byte limit");
        }
        let request: MaintenanceRequest = serde_json::from_slice(frame)
            .map_err(|_| "request frame is not valid maintenance JSON")?;
        let response = self.handle_request(request, expected_owner_generation);
        let encoded = serde_json::to_vec(&response).map_err(|_| "response encoding failed")?;
        if encoded.len() > MAX_FRAME_BYTES {
            return Err("response frame exceeds the configured byte limit");
        }
        Ok(encoded)
    }

    fn dispatch(&self, action: Action) -> Outcome {
        let context = &self.context;
        match action {
            Action::NetworkCost => Outcome::NetworkCost(crate::network::metered()),
            Action::Schedule(input) => match evaluate_schedule(&input) {
                Ok(result) => Outcome::Scheduled(result),
                Err(reason) => invalid(reason),
            },
            Action::Retry(input) => match evaluate_retry(&input) {
                Ok(result) => Outcome::Retry(result),
                Err(reason) => invalid(reason),
            },
            Action::ClassifyFailure(input) => classify_failure(input),
            Action::Identify(input) => {
                Outcome::Identified(Box::new(route::identify(context, &input)))
            }
            Action::Offer {
                installation,
                metadata,
            } => Outcome::Offered(route::offer(context, &installation, metadata.as_deref())),
            Action::Usage {
                installation,
                server_pid,
            } => Outcome::Usage(usage::usage(context, &installation, server_pid)),
            Action::Begin(input) => self.journaled(|engine| {
                let status = engine.begin(*input)?;
                Ok(Outcome::Step(Box::new(status)))
            }),
            Action::Status { operation_id } => self.journaled(|engine| {
                let status = engine.status(&operation_id)?;
                Ok(Outcome::Step(Box::new(status)))
            }),
            Action::Acknowledge {
                operation_id,
                purge_output,
                purge_snapshot,
            } => self.journaled(|engine| {
                engine.acknowledge(&operation_id, purge_output, purge_snapshot)?;
                Ok(Outcome::Acknowledged {})
            }),
        }
    }

    fn journaled(&self, action: impl FnOnce(&Engine) -> Result<Outcome, &'static str>) -> Outcome {
        let Some(engine) = &self.engine else {
            return error(
                ErrorCode::InvalidRequest,
                "this worker was started without a state directory",
            );
        };
        action(engine).unwrap_or_else(|reason| {
            let code = if reason.starts_with("journal_") || reason == "step_not_started" {
                ErrorCode::Internal
            } else {
                ErrorCode::InvalidRequest
            };
            error(code, reason)
        })
    }
}

fn classify_failure(input: FailureInput) -> Outcome {
    if input.operation_id.trim().is_empty()
        || input.attempt_id.trim().is_empty()
        || input.evidence_digest.trim().is_empty()
    {
        return invalid(
            "failure classification requires stable operation, attempt, and evidence IDs",
        );
    }
    let decision = match input.evidence {
        FailureEvidence::RoutineNoChange => FailureDecision::HistoryOnly,
        FailureEvidence::Started => FailureDecision::Started,
        FailureEvidence::PayloadReady => FailureDecision::Staged,
        FailureEvidence::Verified => FailureDecision::Verified,
        FailureEvidence::Waiting
        | FailureEvidence::Warning
        | FailureEvidence::Cancelled
        | FailureEvidence::ConnectionLost => FailureDecision::Quiet,
        FailureEvidence::UncertainWrite if !input.reconciliation_complete => {
            FailureDecision::DeferredUncertain
        }
        FailureEvidence::UncertainWrite => FailureDecision::TerminalIncident,
        FailureEvidence::PermanentSourceFailure
        | FailureEvidence::SignatureRejected
        | FailureEvidence::ExhaustedTransfer
        | FailureEvidence::UnexpectedUnchangedVersion
        | FailureEvidence::HealthCheckFailed => FailureDecision::TerminalIncident,
    };
    Outcome::FailureClassified(decision)
}

fn invalid(reason: &str) -> Outcome {
    error(ErrorCode::InvalidEvidence, reason)
}

fn error(code: ErrorCode, message: &str) -> Outcome {
    Outcome::Error {
        code,
        message: message.to_owned(),
    }
}

#[cfg(test)]
#[path = "process.tests.rs"]
mod tests;
