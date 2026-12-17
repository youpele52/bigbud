use std::fs;
use std::path::{Path, PathBuf};

use super::runner::{CommandResult, RunFailure, Runner};
use super::{ExecutionFailure, check_with, upgrade_with};
use crate::brew::discovery::{DiscoveryInput, discover_homebrew_formula};
use crate::protocol::{Candidate, ToolId};

const CHECKSUM: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn receipt(prefix: &Path, version: &str) {
    let path = prefix.join(format!("Cellar/gh/{version}/INSTALL_RECEIPT.json"));
    fs::create_dir_all(path.parent().expect("receipt parent")).expect("receipt dirs");
    fs::write(
        path,
        format!(r#"{{"source":{{"tap":"homebrew/core","versions":{{"stable":"{version}"}}}}}}"#),
    )
    .expect("receipt fixture");
}

struct Fixture {
    root: PathBuf,
    proof: crate::protocol::InstallationProof,
}
impl Fixture {
    fn new() -> Self {
        let root = crate::brew::fixture_root();
        let prefix = root.join("brew");
        let manager = prefix.join("Library/Homebrew/brew.sh");
        let cellar = prefix.join("Cellar/gh/1.0.0");
        fs::create_dir_all(cellar.join("bin")).expect("Cellar dirs");
        fs::create_dir_all(manager.parent().expect("manager parent")).expect("manager dirs");
        fs::create_dir_all(prefix.join("bin")).expect("prefix bin");
        fs::write(&manager, b"fixture manager").expect("manager fixture");
        fs::write(cellar.join("bin/gh"), b"fixture launcher").expect("launcher fixture");
        receipt(&prefix, "1.0.0");
        std::os::unix::fs::symlink(cellar.join("bin/gh"), prefix.join("bin/gh"))
            .expect("launcher link");
        let input = DiscoveryInput {
            installation_id: "gh-fixture".to_owned(),
            tool: ToolId::GitHubCli,
            launcher_path: prefix.join("bin/gh"),
            manager_path: manager,
            prefix,
            formula: "gh".to_owned(),
            channel: "stable".to_owned(),
            pinned: false,
        };
        let proof = discover_homebrew_formula(&input).expect("fixture proof");
        Self { root, proof }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct Fake {
    root: PathBuf,
    preview: String,
    pin: String,
    stable_version: String,
}
impl Fake {
    fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            preview: "Would upgrade 1 outdated package:\ngh 1.0.0 -> 2.0.0\n".to_owned(),
            pin: String::new(),
            stable_version: "2.0.0".to_owned(),
        }
    }
    fn formula_at(version: &str) -> Vec<u8> {
        format!(r#"{{"formulae":[{{"name":"gh","tap":"homebrew/core","versions":{{"stable":"{version}"}},"urls":{{"stable":{{"checksum":"{CHECKSUM}"}}}},"installed":[{{"version":"1.0.0"}}],"pinned":false}}]}}"#).into_bytes()
    }
}
impl Runner for Fake {
    fn run(&self, _manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        let stdout = match args.first().copied() {
            Some("info") => Self::formula_at(&self.stable_version),
            Some("list") => self.pin.as_bytes().to_vec(),
            Some("upgrade") if args.contains(&"--dry-run") => self.preview.as_bytes().to_vec(),
            Some("upgrade") => {
                let prefix = self.root.join("brew");
                let cellar = prefix.join("Cellar/gh/2.0.0");
                fs::create_dir_all(cellar.join("bin")).map_err(|_| "fixture update failed")?;
                fs::write(cellar.join("bin/gh"), b"updated launcher")
                    .map_err(|_| "fixture update failed")?;
                fs::write(
                    prefix.join("Cellar/gh/2.0.0/INSTALL_RECEIPT.json"),
                    br#"{"source":{"tap":"homebrew/core","versions":{"stable":"2.0.0"}}}"#,
                )
                .map_err(|_| "fixture update failed")?;
                let link = prefix.join("bin/gh");
                fs::remove_file(&link).map_err(|_| "fixture update failed")?;
                std::os::unix::fs::symlink(cellar.join("bin/gh"), link)
                    .map_err(|_| "fixture update failed")?;
                Vec::new()
            }
            _ => return Err("unexpected fake brew invocation"),
        };
        Ok(CommandResult { stdout })
    }
}

fn expected() -> Candidate {
    Candidate {
        version: "2.0.0".to_owned(),
        digest: CHECKSUM.to_owned(),
        source: "homebrew/core".to_owned(),
        channel: "stable".to_owned(),
        compatible: true,
        pinned: false,
        exact_package_id: Some("gh".to_owned()),
    }
}

#[test]
fn offline_check_qualifies_only_exact_single_formula_plan() {
    let fixture = Fixture::new();
    let fake = Fake::new(&fixture.root);
    assert_eq!(
        check_with(&fixture.proof, &fake).expect("qualified candidate"),
        Some(expected())
    );
}

#[test]
fn offline_check_reports_current_formula_as_no_candidate() {
    let fixture = Fixture::new();
    let mut fake = Fake::new(&fixture.root);
    fake.stable_version = "1.0.0".to_owned();
    fake.preview.clear();
    assert_eq!(check_with(&fixture.proof, &fake), Ok(None));
}

#[test]
fn offline_check_refuses_pins_other_package_effects_and_other_core_formulas() {
    let fixture = Fixture::new();
    let mut fake = Fake::new(&fixture.root);
    fake.pin = "gh 1.0.0\n".to_owned();
    assert!(check_with(&fixture.proof, &fake).is_err());
    fake.pin.clear();
    fake.preview.push_str("poppler 1.0 -> 2.0\n");
    assert!(check_with(&fixture.proof, &fake).is_err());
    let mut unsupported = fixture.proof.clone();
    unsupported.tool = ToolId::Poppler;
    unsupported.package_id = Some("poppler".to_owned());
    assert!(check_with(&unsupported, &fake).is_err());
}

#[test]
fn offline_upgrade_verifies_the_new_receipt_and_does_not_retry() {
    let fixture = Fixture::new();
    let fake = Fake::new(&fixture.root);
    assert_eq!(
        upgrade_with(&fixture.proof, &expected(), &fake),
        Ok("Updated gh to 2.0.0".to_owned())
    );
}

#[test]
fn stale_or_modified_candidate_is_rejected_before_upgrade() {
    let fixture = Fixture::new();
    let mut candidate = expected();
    candidate.version = "9.9.9".to_owned();
    assert!(upgrade_with(&fixture.proof, &candidate, &Fake::new(&fixture.root)).is_err());
}

#[test]
fn manager_lock_contention_is_classified_before_dispatch() {
    let fixture = Fixture::new();
    let manager = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(fixture.proof.manager_path.as_deref().expect("manager path"))
        .expect("open validated Homebrew manager");
    manager.try_lock().expect("acquire fixture manager lock");
    assert!(matches!(
        upgrade_with(&fixture.proof, &expected(), &Fake::new(&fixture.root)),
        Err(ExecutionFailure::Rejected(
            "another Homebrew operation holds the manager lock"
        ))
    ));
}

struct NotStartedWrite(Fake);

impl Runner for NotStartedWrite {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        self.0.run(manager, args)
    }

    fn write(&self, _manager: &Path, _args: &[&str]) -> Result<CommandResult, RunFailure> {
        Err(RunFailure::NotStarted("fixture manager did not start"))
    }
}

struct UncertainWrite(Fake);

impl Runner for UncertainWrite {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        self.0.run(manager, args)
    }

    fn write(&self, _manager: &Path, _args: &[&str]) -> Result<CommandResult, RunFailure> {
        Err(RunFailure::OutcomeUncertain(
            "fixture write outcome is unknown",
        ))
    }
}

#[test]
fn manager_start_failure_is_classified_before_dispatch() {
    let fixture = Fixture::new();
    assert!(matches!(
        upgrade_with(
            &fixture.proof,
            &expected(),
            &NotStartedWrite(Fake::new(&fixture.root))
        ),
        Err(ExecutionFailure::Rejected("fixture manager did not start"))
    ));
}

#[test]
fn write_dispatch_failure_is_classified_as_uncertain() {
    let fixture = Fixture::new();
    assert!(matches!(
        upgrade_with(
            &fixture.proof,
            &expected(),
            &UncertainWrite(Fake::new(&fixture.root))
        ),
        Err(ExecutionFailure::Uncertain(
            "fixture write outcome is unknown"
        ))
    ));
}
