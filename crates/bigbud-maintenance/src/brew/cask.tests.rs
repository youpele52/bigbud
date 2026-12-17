#![expect(
    clippy::expect_used,
    reason = "offline fixture setup must fail hard before a test can assert behavior"
)]

use super::{check, check_with, discover, latest, upgrade};
use crate::brew::runner::{CommandResult, Runner};
use crate::protocol::{InstallationProof, ToolId};
use std::fs;
use std::path::{Path, PathBuf};

const DIGEST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

struct Fixture {
    root: PathBuf,
    proof: InstallationProof,
}

impl Fixture {
    fn new(tool: ToolId, token: &str, binary: &str) -> Self {
        let root = crate::brew::fixture_root();
        let cask = root.join("Caskroom").join(token);
        fs::create_dir_all(root.join("bin")).expect("prefix bin");
        fs::create_dir_all(cask.join(".metadata")).expect("receipt directory");
        fs::create_dir_all(cask.join("1.0.0/bin")).expect("version directory");
        fs::write(root.join("bin/brew"), b"fixture manager").expect("manager fixture");
        fs::write(
            cask.join(format!("1.0.0/bin/{binary}")),
            b"fixture launcher",
        )
        .expect("launcher fixture");
        std::os::unix::fs::symlink(
            cask.join(format!("1.0.0/bin/{binary}")),
            root.join("bin").join(binary),
        )
        .expect("launcher link");
        fs::write(
            cask.join(".metadata/INSTALL_RECEIPT.json"),
            format!(
                r#"{{"installed_on_request":true,"source":{{"tap":"homebrew/cask","version":"1.0.0"}},"uninstall_artifacts":[{{"binary":["bin/{binary}"]}}]}}"#
            ),
        )
        .expect("cask receipt");
        let root = root.canonicalize().expect("canonical fixture prefix");
        let proof =
            discover(tool, token, &root.join("bin").join(binary), &root).expect("owned cask proof");
        Self { root, proof }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct Fake {
    token: String,
    auto_updates: bool,
    pinned: bool,
    installed_as_string: bool,
    preview: String,
}

impl Fake {
    fn new(token: &str) -> Self {
        Self {
            token: token.to_owned(),
            auto_updates: false,
            pinned: false,
            installed_as_string: true,
            preview: format!("Would upgrade 1 outdated package:\n{token} 1.0.0 -> 2.0.0\n"),
        }
    }

    fn owner_info(&self) -> Vec<u8> {
        let installed = if self.installed_as_string {
            r#""1.0.0""#
        } else {
            r#"["1.0.0"]"#
        };
        format!(
            r#"{{"casks":[{{"token":"{}","tap":"homebrew/cask","version":"2.0.0","sha256":"{}","installed":{},"auto_updates":{},"pinned":{}}}]}}"#,
            self.token, DIGEST, installed, self.auto_updates, self.pinned
        )
        .into_bytes()
    }
}

impl Runner for Fake {
    fn run(&self, _manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        let stdout = match args.first().copied() {
            Some("info") => self.owner_info(),
            Some("upgrade") if args.contains(&"--dry-run") => self.preview.as_bytes().to_vec(),
            _ => return Err("unexpected fake brew invocation"),
        };
        Ok(CommandResult { stdout })
    }
}

fn cask_metadata(token: &str, version: &str) -> String {
    format!(
        r#"{{"token":"{token}","tap":"homebrew/cask","version":"{version}","sha256":"{DIGEST}","disabled":false}}"#
    )
}

#[test]
fn codex_and_claude_receive_exact_owner_preflighted_candidates() {
    for (tool, token, binary) in [
        (ToolId::Codex, "codex", "codex"),
        (ToolId::ClaudeCode, "claude-code", "claude"),
        (ToolId::ClaudeCode, "claude-code@latest", "claude"),
    ] {
        let fixture = Fixture::new(tool, token, binary);
        let fake = Fake::new(token);
        let candidate = check_with(&fixture.proof, &cask_metadata(token, "2.0.0"), &fake)
            .expect("candidate check")
            .expect("new candidate");
        assert!(!candidate.compatible);
        assert_eq!(candidate.exact_package_id.as_deref(), Some(token));
        assert_eq!(candidate.source, "homebrew/cask");
        assert_eq!(candidate.channel, token);
    }
}

#[test]
fn owner_preflight_requires_homebrews_installed_version_string() {
    let fixture = Fixture::new(ToolId::Codex, "codex", "codex");
    let mut fake = Fake::new("codex");
    fake.installed_as_string = true;
    let candidate = check_with(&fixture.proof, &cask_metadata("codex", "2.0.0"), &fake)
        .expect("owner preflight")
        .expect("exact candidate");
    assert!(!candidate.compatible);
    fake.installed_as_string = false;
    assert!(check_with(&fixture.proof, &cask_metadata("codex", "2.0.0"), &fake).is_err());
}

#[test]
fn pinned_cask_remains_an_advisory_candidate() {
    let fixture = Fixture::new(ToolId::Codex, "codex", "codex");
    let mut fake = Fake::new("codex");
    fake.pinned = true;
    let candidate = check_with(&fixture.proof, &cask_metadata("codex", "2.0.0"), &fake)
        .expect("owner preflight")
        .expect("exact candidate");
    assert!(candidate.pinned);
    assert!(!candidate.compatible);
}

#[test]
fn candidate_preflight_rejects_wrong_feed_owner_and_unbounded_preview() {
    let fixture = Fixture::new(ToolId::Codex, "codex", "codex");
    let fake = Fake::new("codex");
    assert!(check_with(&fixture.proof, &cask_metadata("other", "2.0.0"), &fake).is_err());
    let mut fake = fake;
    fake.preview.push_str("unrelated 1.0 -> 2.0\n");
    assert!(check_with(&fixture.proof, &cask_metadata("codex", "2.0.0"), &fake).is_err());
}

#[test]
fn vendor_self_update_stays_advisory_and_never_qualifies_execution() {
    let fixture = Fixture::new(ToolId::ClaudeCode, "claude-code", "claude");
    let mut fake = Fake::new("claude-code");
    fake.auto_updates = true;
    let candidate = check_with(
        &fixture.proof,
        &cask_metadata("claude-code", "2.0.0"),
        &fake,
    )
    .expect("advisory check")
    .expect("candidate");
    assert!(!candidate.compatible);
    assert!(upgrade(&fixture.proof, &candidate).is_err());
    assert!(!super::is_execution_qualified(&fixture.proof));
}

#[test]
fn public_preflight_on_a_noncanonical_prefix_is_advisory_only() {
    let fixture = Fixture::new(ToolId::Codex, "codex", "codex");
    let candidate = check(&fixture.proof, &cask_metadata("codex", "2.0.0"))
        .expect("read-only advisory")
        .expect("candidate");
    assert!(!candidate.compatible);
}

#[test]
fn cask_discovery_proves_artifact_and_receipt_and_rejects_stale_receipt() {
    let fixture = Fixture::new(ToolId::Codex, "codex", "codex");
    let metadata = cask_metadata("codex", "2.0.0");
    assert!(
        latest(&fixture.proof, &metadata)
            .expect("candidate")
            .is_some()
    );
    assert!(!crate::selection::adapter_qualified(&fixture.proof));
    fs::write(
        fixture
            .root
            .join("Caskroom/codex/.metadata/INSTALL_RECEIPT.json"),
        "{}",
    )
    .expect("change receipt");
    assert!(latest(&fixture.proof, &metadata).is_err());
}
