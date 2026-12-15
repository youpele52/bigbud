use std::fs;
use std::path::PathBuf;

use super::{DiscoveryInput, discover_homebrew_formula, revalidate_homebrew_proof};
use crate::protocol::ToolId;

struct Fixture {
    root: PathBuf,
    input: DiscoveryInput,
}

impl Fixture {
    fn new() -> std::io::Result<Self> {
        let root = crate::brew::fixture_root();
        let prefix = root.join("brew");
        let manager = prefix.join("Library/Homebrew/brew.sh");
        let launcher = prefix.join("Cellar/gh/2.0/bin/gh");
        let manager_dir = prefix.join("Library/Homebrew");
        let launcher_dir = prefix.join("Cellar/gh/2.0/bin");
        let version_dir = prefix.join("Cellar/gh/2.0");
        fs::create_dir_all(&manager_dir)?;
        fs::create_dir_all(&launcher_dir)?;
        fs::write(&manager, b"fixture manager")?;
        fs::write(&launcher, b"fixture executable")?;
        fs::write(
            version_dir.join("INSTALL_RECEIPT.json"),
            br#"{"source":{"tap":"homebrew/core","versions":{"stable":"2.0"}}}"#,
        )?;
        Ok(Self {
            root,
            input: DiscoveryInput {
                installation_id: "selected-gh".to_owned(),
                tool: ToolId::GitHubCli,
                launcher_path: launcher,
                manager_path: manager,
                prefix,
                formula: "gh".to_owned(),
                channel: "stable".to_owned(),
                pinned: false,
            },
        })
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn discovers_owned_formula_from_canonical_launcher_and_nested_receipt_version() {
    let fixture = Fixture::new();
    assert!(fixture.is_ok());
    let Ok(fixture) = fixture else {
        return;
    };
    let proof = discover_homebrew_formula(&fixture.input);
    assert!(proof.is_ok());
    let Ok(proof) = proof else {
        return;
    };
    assert_eq!(proof.observed_version.as_deref(), Some("2.0"));
    assert_eq!(proof.source.as_deref(), Some("homebrew/core"));
    assert!(revalidate_homebrew_proof(&proof).is_ok());
}

#[test]
fn changed_receipt_invalidates_prior_proof() {
    let fixture = Fixture::new();
    assert!(fixture.is_ok());
    let Ok(fixture) = fixture else {
        return;
    };
    let proof = discover_homebrew_formula(&fixture.input);
    assert!(proof.is_ok());
    let Ok(proof) = proof else {
        return;
    };
    let receipt = fixture
        .input
        .prefix
        .join("Cellar/gh/2.0/INSTALL_RECEIPT.json");
    let write = fs::write(
        receipt,
        br#"{"source":{"tap":"homebrew/core","versions":{"stable":"2.1"}}}"#,
    );
    assert!(write.is_ok());
    assert!(revalidate_homebrew_proof(&proof).is_err());
}

#[test]
fn traversal_formula_is_rejected_before_path_resolution() {
    let fixture = Fixture::new();
    assert!(fixture.is_ok());
    let Ok(mut fixture) = fixture else {
        return;
    };
    fixture.input.formula = "../gh".to_owned();
    assert!(matches!(
        discover_homebrew_formula(&fixture.input),
        Err("package and version identities must be single safe path components")
    ));
}

#[test]
fn provider_formula_adapters_remain_unqualified_without_verified_core_launchers() {
    assert_eq!(super::formula_for(&ToolId::CliProxyApi), None);
    assert_eq!(super::formula_for(&ToolId::OpenCode), None);
}

#[test]
fn a_copied_launcher_outside_the_cellar_is_not_ownership() -> std::io::Result<()> {
    let mut fixture = Fixture::new()?;
    let copy = fixture.input.prefix.join("bin/gh");
    fs::create_dir_all(fixture.input.prefix.join("bin"))?;
    fs::copy(&fixture.input.launcher_path, &copy)?;
    fixture.input.launcher_path = copy;
    if discover_homebrew_formula(&fixture.input).is_ok() {
        return Err(std::io::Error::other(
            "copied launcher unexpectedly accepted",
        ));
    }
    Ok(())
}
