use super::super::discovery::fixture;
use super::latest;
use crate::protocol::ToolId;

fn response(package: &str, version: &str) -> Vec<u8> {
    format!(
        r#"{{"name":"{package}","version":"{version}","dist":{{"integrity":"sha512-{}==","tarball":"https://registry.npmjs.org/{encoded}/-/{unscoped}-{version}.tgz"}},"scripts":{{}},"dependencies":{{}},"optionalDependencies":{{}}}}"#,
        "A".repeat(86),
        unscoped = package.rsplit('/').next().expect("scoped package"),
        encoded = package.replace('/', "%2f")
    ).into_bytes()
}

#[test]
fn validates_candidates_for_each_supported_scoped_package() {
    let fixtures = [
        (ToolId::Pi, "@earendil-works/pi-coding-agent"),
        (ToolId::Codex, "@openai/codex"),
        (ToolId::ClaudeCode, "@anthropic-ai/claude-code"),
        (ToolId::OpenCode, "@opencode/cli"),
        (ToolId::Copilot, "@github/copilot"),
    ];
    for (tool, package) in fixtures {
        let (root, proof) = fixture(tool);
        let candidate = latest(&proof, &response(package, "1.1.0"))
            .expect("new stable registry candidate")
            .expect("newer advisory candidate");
        assert_eq!(candidate.exact_package_id.as_deref(), Some(package));
        assert_eq!(candidate.version, "1.1.0");
        assert_eq!(candidate.source, "https://registry.npmjs.org/");
        assert_eq!(candidate.digest, format!("sha512-{}==", "A".repeat(86)));
        std::fs::remove_dir_all(root).expect("remove fixture tree");
    }
}

#[test]
fn accepts_current_metadata_and_rejects_wrong_scope_or_bad_integrity() {
    let (root, proof) = fixture(ToolId::Codex);
    assert_eq!(
        latest(&proof, &response("@openai/codex", "1.0.0")),
        Ok(None)
    );
    assert!(latest(&proof, &response("@opencode/cli", "1.1.0")).is_err());
    let malformed =
        br#"{"name":"@openai/codex","version":"1.1.0","dist":{"integrity":"sha1-bad"}}"#;
    assert!(latest(&proof, malformed).is_err());
    let advisory_metadata = String::from_utf8(response("@openai/codex", "1.1.0"))
        .expect("fixture JSON")
        .replace(
            "\"scripts\":{}",
            "\"scripts\":{\"install\":\"node setup.js\"}",
        )
        .replace(
            "\"dependencies\":{}",
            "\"dependencies\":{\"setup-helper\":\"*\"}",
        );
    assert!(latest(&proof, advisory_metadata.as_bytes()).is_ok());
    std::fs::remove_dir_all(root).expect("remove fixture tree");
}
