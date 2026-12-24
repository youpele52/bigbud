use super::Engine;
use crate::context::Context;
use crate::context::fixture::Sandbox;
use crate::protocol::{
    BeginInput, Candidate, ExecutionGrant, InstallationProof, StepInput, StepKind, StepState,
    StepStatus,
};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) struct Run {
    pub engine: Engine,
    pub proof: InstallationProof,
    pub candidate: Candidate,
}

impl Run {
    pub fn new(sandbox: &Sandbox, proof: InstallationProof, candidate: Candidate) -> Self {
        Self::with(sandbox, sandbox.context.clone(), proof, candidate)
    }

    pub fn with(
        sandbox: &Sandbox,
        context: Context,
        proof: InstallationProof,
        candidate: Candidate,
    ) -> Self {
        Self {
            engine: Engine::open(&state(sandbox), Arc::new(context)).expect("journal"),
            proof,
            candidate,
        }
    }

    pub fn input(&self, id: &str, kind: StepKind, attempt: u32) -> BeginInput {
        BeginInput {
            operation_id: id.to_owned(),
            attempt,
            step: StepInput {
                kind,
                installation: self.proof.clone(),
                candidate: self.candidate.clone(),
                approved_digest: None,
                grant: (kind == StepKind::Install).then(|| ExecutionGrant {
                    authorized: true,
                    installation_id: self.proof.installation_id.clone(),
                    candidate_digest: self.candidate.digest.clone(),
                    grant_generation: 1,
                }),
            },
        }
    }

    pub fn step(&self, id: &str, kind: StepKind) -> StepStatus {
        self.engine
            .begin(self.input(id, kind, 1))
            .expect("accepted step");
        self.wait(id)
    }

    /// The change list's digest, as the user would approve it.
    pub fn approve(&self, id: &str) -> String {
        let status = self.step(id, StepKind::Preview);
        assert_eq!(status.state, StepState::Succeeded, "{:?}", status.failure);
        status.result.expect("preview")["digest"]
            .as_str()
            .expect("digest")
            .to_owned()
    }

    pub fn install(&self, id: &str, attempt: u32, digest: &str) -> BeginInput {
        let mut input = self.input(id, StepKind::Install, attempt);
        input.step.approved_digest = Some(digest.to_owned());
        input
    }

    pub fn wait(&self, id: &str) -> StepStatus {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let status = self.engine.status(id).expect("status");
            if status.state != StepState::Running {
                return status;
            }
            assert!(Instant::now() < deadline, "step did not end");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

pub(crate) fn state(sandbox: &Sandbox) -> PathBuf {
    sandbox.root.join("state")
}

pub(crate) fn code(status: &StepStatus) -> &str {
    status
        .failure
        .as_ref()
        .map_or("no failure", |failure| failure.code.as_str())
}
