use std::io::BufRead;

use crate::brew::discovery::{
    DiscoveryInput, discover_homebrew_formula, revalidate_homebrew_proof,
};
use crate::protocol::{
    Action, Candidate, ErrorCode, FailureDecision, FailureEvidence, FailureInput,
    InstallationProof, MaintenanceRequest, MaintenanceResponse, Outcome, VersionResult,
};
use crate::schedule::{evaluate_retry, evaluate_schedule};
use crate::selection::{CandidateDecision, probe_selected_installation, validate_candidate};
use crate::{MAX_FRAME_BYTES, PROTOCOL_VERSION};

pub fn handle_request(
    request: MaintenanceRequest,
    expected_owner_generation: u64,
) -> MaintenanceResponse {
    let request_id = request.request_id.clone();
    let owner_generation = request.owner_generation;
    let outcome = if request.protocol_version != PROTOCOL_VERSION {
        Outcome::Error {
            code: ErrorCode::UnsupportedProtocol,
            message: "unsupported maintenance protocol version".to_owned(),
        }
    } else if request_id.is_empty() || request_id.len() > 128 {
        Outcome::Error {
            code: ErrorCode::InvalidRequest,
            message: "request_id must contain 1 to 128 bytes".to_owned(),
        }
    } else if owner_generation != expected_owner_generation {
        Outcome::Error {
            code: ErrorCode::StaleOwner,
            message: "owner generation does not match process generation".to_owned(),
        }
    } else {
        dispatch(request.action)
    };
    MaintenanceResponse {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        owner_generation,
        outcome,
    }
}

pub fn handle_frame(frame: &[u8], expected_owner_generation: u64) -> Result<Vec<u8>, &'static str> {
    if frame.len() > MAX_FRAME_BYTES {
        return Err("request frame exceeds the configured byte limit");
    }
    let request: MaintenanceRequest =
        serde_json::from_slice(frame).map_err(|_| "request frame is not valid maintenance JSON")?;
    let response = handle_request(request, expected_owner_generation);
    let mut encoded = serde_json::to_vec(&response).map_err(|_| "response encoding failed")?;
    if encoded.len() + 1 > MAX_FRAME_BYTES {
        return Err("response frame exceeds the configured byte limit");
    }
    encoded.push(b'\n');
    Ok(encoded)
}

pub fn read_bounded_frame<R: BufRead>(reader: &mut R) -> Result<Option<Vec<u8>>, &'static str> {
    let mut frame = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .map_err(|_| "failed reading maintenance input")?;
        if available.is_empty() {
            if frame.is_empty() {
                return Ok(None);
            }
            return Ok(Some(frame));
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take_len = newline.map_or(available.len(), |index| index + 1);
        if frame.len().saturating_add(take_len) > MAX_FRAME_BYTES {
            return Err("request frame exceeds the configured byte limit");
        }
        let Some(chunk) = available.get(..take_len) else {
            return Err("failed to read complete maintenance frame");
        };
        frame.extend_from_slice(chunk);
        reader.consume(take_len);
        if newline.is_some() {
            if frame.last() == Some(&b'\n') {
                frame.pop();
            }
            if frame.last() == Some(&b'\r') {
                frame.pop();
            }
            return Ok(Some(frame));
        }
    }
}

fn dispatch(action: Action) -> Outcome {
    match action {
        Action::InspectOwnership(input) => match crate::ownership::inventory(&input) {
            Some(row) => Outcome::OwnershipRecord(row),
            None => invalid("unverified installation record"),
        },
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
        Action::DiscoverHomebrew(spec) => {
            let input = DiscoveryInput {
                installation_id: spec.installation_id,
                tool: spec.tool,
                launcher_path: spec.launcher_path.into(),
                manager_path: spec.manager_path.into(),
                prefix: spec.prefix.into(),
                formula: spec.formula,
                channel: spec.channel,
                pinned: spec.pinned,
            };
            match discover_homebrew_formula(&input) {
                Ok(proof) => Outcome::InstallationDiscovered(Box::new(proof)),
                Err(reason) => invalid(reason),
            }
        }
        Action::DiscoverCask {
            tool,
            token,
            launcher_path,
            prefix,
        } => {
            match crate::brew::cask::discover(tool, &token, launcher_path.as_ref(), prefix.as_ref())
            {
                Ok(proof) => Outcome::InstallationDiscovered(Box::new(proof)),
                Err(reason) => invalid(reason),
            }
        }
        Action::DiscoverNpm {
            tool,
            launcher_path,
            manager_path,
        } => match crate::npm::discover(tool, launcher_path.as_ref(), manager_path.as_ref()) {
            Ok(proof) => Outcome::InstallationDiscovered(Box::new(proof)),
            Err(reason) => invalid(reason),
        },
        Action::Candidate {
            installation,
            metadata,
        } => {
            let qualified = crate::selection::adapter_qualified(&installation);
            if installation.installer == crate::InstallerKind::HomebrewCask {
                return match metadata
                    .as_deref()
                    .ok_or("missing cask metadata")
                    .and_then(|data| crate::brew::cask::check(&installation, data))
                {
                    Ok(item) => {
                        let eligible = item.as_ref().is_some_and(|candidate| candidate.compatible);
                        Outcome::Versions(VersionResult {
                            candidates: item.into_iter().collect(),
                            disabled_reason: (!eligible).then(|| {
                                "Homebrew cask updates remain advisory pending in-place qualification".into()
                            }),
                        })
                    }
                    Err(reason) => invalid(reason),
                };
            }
            if installation.installer == crate::InstallerKind::GlobalNpm {
                let Some(json) = metadata else {
                    return invalid("unqualified source");
                };
                return match crate::npm::latest(&installation, json.as_bytes()) {
                    Ok(offer) => Outcome::Versions(VersionResult {
                        candidates: offer.into_iter().collect(),
                        disabled_reason: Some("npm update metadata is advisory only".to_owned()),
                    }),
                    Err(reason) => invalid(reason),
                };
            }
            let candidate = match metadata {
                None if qualified => crate::brew::check(&installation),
                _ => return invalid("unqualified source"),
            };
            match candidate {
                Ok(item) => Outcome::Versions(VersionResult {
                    candidates: item.into_iter().collect(),
                    disabled_reason: (!qualified).then(|| "Check only".to_owned()),
                }),
                Err(reason) => invalid(reason),
            }
        }
        Action::VerifyFormula(proof) => match crate::brew::health::verify(&proof) {
            Ok(version) => Outcome::Installed { version },
            Err(reason) => invalid(reason),
        },
        Action::Probe(proof) => match revalidate_homebrew_proof(&proof) {
            Ok(target) => Outcome::InstallationProbed {
                canonical_target: target.to_string_lossy().into_owned(),
            },
            Err(reason) => invalid(reason),
        },
        Action::AvailableVersions {
            installation,
            candidates,
        } => available_versions(&installation, candidates),
        Action::Execute { plan, grant } => execute(plan, grant),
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

fn available_versions(proof: &InstallationProof, candidates: Vec<Candidate>) -> Outcome {
    if proof.installer == crate::InstallerKind::GlobalNpm {
        return Outcome::Versions(VersionResult {
            candidates: Vec::new(),
            disabled_reason: Some("npm update metadata is advisory only".to_owned()),
        });
    }
    if let Err(reason) = revalidate_homebrew_proof(proof) {
        return invalid(reason);
    }
    let matching = candidates
        .into_iter()
        .filter(|candidate| candidate_matches_selection(proof, candidate))
        .collect();
    Outcome::Versions(VersionResult {
        candidates: matching,
        disabled_reason: Some(
            "no qualified adapter can safely execute this package update".to_owned(),
        ),
    })
}

fn candidate_matches_selection(proof: &InstallationProof, candidate: &Candidate) -> bool {
    candidate.compatible
        && !candidate.pinned
        && !proof.pinned
        && !candidate.version.trim().is_empty()
        && !candidate.digest.trim().is_empty()
        && proof.source.as_deref() == Some(candidate.source.as_str())
        && proof.channel.as_deref() == Some(candidate.channel.as_str())
        && proof.package_id.as_deref() == candidate.exact_package_id.as_deref()
}

fn execute(
    plan: crate::protocol::ExecutionPlan,
    grant: crate::protocol::ExecutionGrant,
) -> Outcome {
    if !grant.authorized
        || grant.installation_id != plan.installation.installation_id
        || grant.candidate_digest != plan.candidate.digest
        || grant.grant_generation == 0
    {
        return Outcome::ExecutionRejected {
            reason:
                "execution authorization does not match the selected installation and candidate"
                    .to_owned(),
        };
    }
    if plan.expected_evidence_digest != plan.installation.evidence_digest
        || !(1..=3).contains(&plan.attempt)
    {
        return Outcome::ExecutionRejected {
            reason: "execution plan is stale or has an invalid attempt number".to_owned(),
        };
    }
    let ownership_check = match &plan.installation.installer {
        crate::InstallerKind::HomebrewFormula => {
            revalidate_homebrew_proof(&plan.installation).map(|_| ())
        }
        crate::InstallerKind::HomebrewCask => Ok(()),
        _ => Err("no guarded Homebrew adapter is qualified for this installer"),
    };
    if let Err(reason) = ownership_check {
        return Outcome::ExecutionRejected {
            reason: reason.to_owned(),
        };
    }
    if let CandidateDecision::Rejected(reason) =
        validate_candidate(&plan.installation, &plan.candidate)
    {
        return Outcome::ExecutionRejected {
            reason: reason.to_owned(),
        };
    }
    if let Err(reason) = probe_selected_installation(&plan.installation) {
        return Outcome::ExecutionRejected {
            reason: reason.to_owned(),
        };
    }
    let result = match &plan.installation.installer {
        crate::InstallerKind::HomebrewFormula => {
            crate::brew::upgrade(&plan.installation, &plan.candidate)
        }
        crate::InstallerKind::HomebrewCask => {
            crate::brew::cask::upgrade(&plan.installation, &plan.candidate)
        }
        _ => Err(crate::brew::ExecutionFailure::Rejected(
            "no guarded Homebrew adapter is qualified for this installer",
        )),
    };
    match result {
        Ok(_) => Outcome::Installed {
            version: plan.candidate.version,
        },
        Err(crate::brew::ExecutionFailure::Rejected(reason)) => Outcome::ExecutionRejected {
            reason: reason.to_owned(),
        },
        Err(crate::brew::ExecutionFailure::Uncertain(reason)) => Outcome::ExecutionUncertain {
            reason: reason.to_owned(),
        },
    }
}

fn invalid(reason: &str) -> Outcome {
    Outcome::Error {
        code: ErrorCode::InvalidEvidence,
        message: reason.to_owned(),
    }
}

#[cfg(test)]
#[path = "process.tests.rs"]
mod tests;
