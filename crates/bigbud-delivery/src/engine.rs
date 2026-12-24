use std::collections::BTreeSet;

use crate::{
    AckDecision, AckOutcome, AckRejectReason, AckRequest, DispatchBatch, IgnoreReason, JobDecision,
    JobState, Lease, MAX_ATTEMPTS, MAX_BATCH_SIZE,
};

const MAX_LEASE_MS: u64 = 15 * 60 * 1000;
const MAX_RETRY_MS: u64 = 60 * 60 * 1000;
const BASE_RETRY_MS: u64 = 1_000;
const MAX_JOB_ID_BYTES: usize = 256;
const MAX_CLAIM_NONCE_BYTES: usize = 256;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DecisionError {
    EmptyJobId,
    OversizedJobId,
    DuplicateJobId,
    EmptyClaimToken,
    OversizedClaimToken,
    InvalidOwnerGeneration,
    BatchTooLarge,
    InvalidLimit,
    InvalidLeaseDuration,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Decision {
    Claims(Vec<JobDecision>),
    Ack(AckDecision),
}

pub fn decide_batch(batch: &DispatchBatch, claim_nonce: &str) -> Result<Decision, DecisionError> {
    if batch.owner_generation == 0 {
        return Err(DecisionError::InvalidOwnerGeneration);
    }
    if batch.jobs.len() > MAX_BATCH_SIZE {
        return Err(DecisionError::BatchTooLarge);
    }
    if batch.limit == 0 || batch.limit > MAX_BATCH_SIZE {
        return Err(DecisionError::InvalidLimit);
    }
    if batch.lease_ms == 0 || batch.lease_ms > MAX_LEASE_MS {
        return Err(DecisionError::InvalidLeaseDuration);
    }
    if claim_nonce.is_empty() {
        return Err(DecisionError::EmptyClaimToken);
    }
    if claim_nonce.len() > MAX_CLAIM_NONCE_BYTES {
        return Err(DecisionError::OversizedClaimToken);
    }

    let mut seen = BTreeSet::new();
    for job in &batch.jobs {
        if job.job_id.is_empty() {
            return Err(DecisionError::EmptyJobId);
        }
        if job.job_id.len() > MAX_JOB_ID_BYTES {
            return Err(DecisionError::OversizedJobId);
        }
        if !seen.insert(job.job_id.as_str()) {
            return Err(DecisionError::DuplicateJobId);
        }
    }

    let mut decisions = Vec::with_capacity(batch.jobs.len());
    let mut claims = 0;
    for job in &batch.jobs {
        let decision = match job.state {
            JobState::Ready if job.attempt >= MAX_ATTEMPTS => JobDecision::Park {
                job_id: job.job_id.clone(),
                reason: "attempt limit exhausted".to_owned(),
            },
            JobState::Ready if job.due_at_ms > batch.now_ms => JobDecision::Ignore {
                job_id: job.job_id.clone(),
                reason: IgnoreReason::NotDue,
            },
            JobState::Ready if claims >= batch.limit => JobDecision::Ignore {
                job_id: job.job_id.clone(),
                reason: IgnoreReason::BatchLimit,
            },
            JobState::Ready => {
                claims += 1;
                let attempt = job.attempt.saturating_add(1);
                let expires_at_ms = batch.now_ms.saturating_add(batch.lease_ms);
                let token = claim_token(claim_nonce, batch.owner_generation, &job.job_id, attempt);
                JobDecision::Claim {
                    job_id: job.job_id.clone(),
                    lease: Lease {
                        owner_generation: batch.owner_generation,
                        token,
                        expires_at_ms,
                    },
                    attempt,
                }
            }
            JobState::Leased => match &job.lease {
                Some(lease)
                    if lease.expires_at_ms > batch.now_ms
                        && lease.owner_generation == batch.owner_generation
                        && lease.token
                            == claim_token(
                                claim_nonce,
                                batch.owner_generation,
                                &job.job_id,
                                job.attempt,
                            ) =>
                {
                    JobDecision::Claim {
                        job_id: job.job_id.clone(),
                        lease: lease.clone(),
                        attempt: job.attempt,
                    }
                }
                Some(lease)
                    if lease.expires_at_ms > batch.now_ms
                        && lease.owner_generation == batch.owner_generation =>
                {
                    JobDecision::KeepLease {
                        job_id: job.job_id.clone(),
                    }
                }
                _ if job.due_at_ms > batch.now_ms => JobDecision::Defer {
                    job_id: job.job_id.clone(),
                    due_at_ms: job.due_at_ms,
                },
                _ if claims < batch.limit && job.attempt < MAX_ATTEMPTS => {
                    claims += 1;
                    let attempt = job.attempt.saturating_add(1);
                    let expires_at_ms = batch.now_ms.saturating_add(batch.lease_ms);
                    let token =
                        claim_token(claim_nonce, batch.owner_generation, &job.job_id, attempt);
                    JobDecision::Claim {
                        job_id: job.job_id.clone(),
                        lease: Lease {
                            owner_generation: batch.owner_generation,
                            token,
                            expires_at_ms,
                        },
                        attempt,
                    }
                }
                _ if job.attempt >= MAX_ATTEMPTS => JobDecision::Park {
                    job_id: job.job_id.clone(),
                    reason: "attempt limit exhausted".to_owned(),
                },
                _ => JobDecision::Ignore {
                    job_id: job.job_id.clone(),
                    reason: IgnoreReason::BatchLimit,
                },
            },
            JobState::Parked => JobDecision::Ignore {
                job_id: job.job_id.clone(),
                reason: IgnoreReason::AlreadyParked,
            },
            JobState::Complete => JobDecision::Ignore {
                job_id: job.job_id.clone(),
                reason: IgnoreReason::AlreadyComplete,
            },
        };
        decisions.push(decision);
    }
    Ok(Decision::Claims(decisions))
}

pub fn decide_ack(ack: &AckRequest) -> AckDecision {
    let attempt = ack.attempt;
    if ack.job_id.is_empty() || ack.job_id.len() > MAX_JOB_ID_BYTES {
        return reject(&ack.job_id, AckRejectReason::LeaseMismatch);
    }
    if ack.owner_generation != ack.expected_lease.owner_generation {
        return reject(&ack.job_id, AckRejectReason::StaleOwner);
    }
    if ack.expected_lease.token.is_empty()
        || ack.current_lease.as_ref() != Some(&ack.expected_lease)
    {
        return reject(&ack.job_id, AckRejectReason::LeaseMismatch);
    }
    if ack.expected_lease.expires_at_ms <= ack.now_ms {
        return reject(&ack.job_id, AckRejectReason::ExpiredLease);
    }
    if attempt == 0 || attempt > MAX_ATTEMPTS {
        return reject(&ack.job_id, AckRejectReason::AttemptsExhausted);
    }
    match &ack.outcome {
        AckOutcome::Delivered { receipt_id } if receipt_id.is_empty() => {
            reject(&ack.job_id, AckRejectReason::EmptyReceipt)
        }
        AckOutcome::Delivered { receipt_id } => AckDecision::Complete {
            job_id: ack.job_id.clone(),
            receipt_id: receipt_id.clone(),
        },
        AckOutcome::PermanentFailure { reason } if reason.is_empty() => {
            reject(&ack.job_id, AckRejectReason::EmptyReason)
        }
        AckOutcome::PermanentFailure { reason } => AckDecision::Park {
            job_id: ack.job_id.clone(),
            reason: reason.clone(),
            attempt,
        },
        AckOutcome::TransientFailure { .. } if attempt >= MAX_ATTEMPTS => AckDecision::Park {
            job_id: ack.job_id.clone(),
            reason: "attempt limit exhausted".to_owned(),
            attempt,
        },
        AckOutcome::TransientFailure { retry_after_ms } => {
            let delay = retry_after_ms
                .map(|requested| requested.min(MAX_RETRY_MS))
                .unwrap_or_else(|| retry_delay_ms(&ack.job_id, attempt));
            AckDecision::Retry {
                job_id: ack.job_id.clone(),
                due_at_ms: ack.now_ms.saturating_add(delay),
                attempt,
            }
        }
    }
}

pub fn retry_delay_ms(job_id: &str, attempt: u32) -> u64 {
    let shift = attempt.saturating_sub(1).min(31);
    let base = BASE_RETRY_MS
        .saturating_mul(1_u64 << shift)
        .min(MAX_RETRY_MS);
    let jitter_range = base / 4;
    if jitter_range == 0 {
        return base;
    }
    let hash = job_id.bytes().fold(attempt as u64, |state, byte| {
        state
            .wrapping_mul(1_099_511_628_211)
            .wrapping_add(u64::from(byte))
    });
    let jitter = hash % jitter_range.saturating_add(1);
    base.saturating_sub(jitter_range / 2)
        .saturating_add(jitter)
        .min(MAX_RETRY_MS)
}

fn reject(job_id: &str, reason: AckRejectReason) -> AckDecision {
    AckDecision::Reject {
        job_id: job_id.to_owned(),
        reason,
    }
}

fn claim_token(claim_nonce: &str, generation: u64, job_id: &str, attempt: u32) -> String {
    format!(
        "{}:{claim_nonce}:{generation}:{}:{job_id}:{attempt}",
        claim_nonce.len(),
        job_id.len()
    )
}
