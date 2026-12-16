use super::{CandidateDecision, probe_selected_installation, validate_candidate};
use crate::protocol::{Candidate, InstallationProof, InstallerKind, ToolId};

fn fake_proof(path: &str) -> InstallationProof {
    InstallationProof {
        installation_id: "selected-installation".to_owned(),
        tool: ToolId::GitHubCli,
        installer: InstallerKind::HomebrewFormula,
        launcher_path: path.to_owned(),
        canonical_target: path.to_owned(),
        observed_version: Some("1.0".to_owned()),
        package_id: Some("gh".to_owned()),
        manager_path: Some("/fixture/brew".to_owned()),
        manager_identity: Some("fixture-manager-proof".to_owned()),
        source: Some("homebrew-core".to_owned()),
        scope: Some("user".to_owned()),
        prefix: Some("/fixture/prefix".to_owned()),
        channel: Some("stable".to_owned()),
        pinned: false,
        ownership_proof: "fixture-receipt".to_owned(),
        evidence_digest: "fixture-digest".to_owned(),
    }
}

#[test]
fn selected_probe_confirms_actual_path_and_file_without_running_it() {
    let path = std::env::current_exe().expect("test executable path");
    let path_text = path.to_string_lossy().into_owned();
    assert_eq!(
        probe_selected_installation(&fake_proof(&path_text)),
        Ok(path.canonicalize().expect("canonical test executable path"))
    );
}

#[test]
fn path_drift_fails_closed() {
    let missing = std::env::current_exe()
        .expect("test executable path")
        .join("missing-launcher");
    let proof = fake_proof(&missing.to_string_lossy());
    assert_eq!(
        probe_selected_installation(&proof),
        Err("selected launcher cannot be resolved")
    );
}

#[test]
fn no_unqualified_adapter_accepts_candidate_or_falls_back() {
    let proof = fake_proof("/fixture/gh");
    let candidate = Candidate {
        version: "2.0".to_owned(),
        digest: "sha256:fixture".to_owned(),
        source: "homebrew-core".to_owned(),
        channel: "stable".to_owned(),
        compatible: true,
        pinned: false,
        exact_package_id: Some("gh".to_owned()),
    };
    assert_eq!(
        validate_candidate(&proof, &candidate),
        CandidateDecision::Rejected("no qualified safe update adapter for this installation")
    );
}
