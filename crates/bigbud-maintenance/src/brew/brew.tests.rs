use super::fixture::{CHECKSUM, candidate};
use super::{offer, preview};
use crate::context::fixture::Sandbox;
use crate::protocol::{InstallerKind, OfferStatus, ToolId};
use crate::route;

fn feed(version: &str, revision: u32) -> String {
    format!(
        r#"{{"name":"gh","tap":"homebrew/core","versions":{{"stable":"{version}"}},"revision":{revision},
        "urls":{{"stable":{{"checksum":"{CHECKSUM}"}}}},"disabled":false}}"#
    )
}

#[test]
fn identifies_folders_with_a_revision_and_zero_padded_versions() {
    for (tool, name, command, folder, recorded) in [
        (ToolId::GitHubCli, "gh", "gh", "4.1.1_2", "4.1.1"),
        (
            ToolId::Poppler,
            "poppler",
            "pdftotext",
            "25.08.0",
            "25.08.0",
        ),
    ] {
        let sandbox = Sandbox::new();
        sandbox.homebrew();
        sandbox.formula(name, command, folder, recorded);
        let proof = sandbox.identified(tool, &format!("brew/bin/{command}"));
        assert_eq!(proof.installer, InstallerKind::HomebrewFormula);
        assert_eq!(proof.observed_version.as_deref(), Some(folder));
    }
}

#[test]
fn refuses_other_taps_copied_launchers_and_mismatched_receipts() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let receipt = "brew/Cellar/gh/1.0.0/INSTALL_RECEIPT.json";
    let find = |launcher: &str| {
        route::find(
            &sandbox.context,
            &sandbox.input(ToolId::GitHubCli, launcher),
        )
        .map(|found| found.proof.installer)
    };
    sandbox.script("elsewhere/gh", "echo gh version 1.0.0");
    assert_eq!(find("elsewhere/gh"), Err("unknown_installer"));
    sandbox.write(
        receipt,
        r#"{"source":{"tap":"homebrew/core","versions":{"stable":"1.1.0"}}}"#,
    );
    assert_eq!(find("brew/bin/gh"), Err("source_unverified"));
    sandbox.write(
        receipt,
        r#"{"source":{"tap":"me/tap","versions":{"stable":"1.0.0"}}}"#,
    );
    assert_eq!(find("brew/bin/gh"), Err("custom_source"));
    assert_eq!(
        route::revalidate(&sandbox.context, &proof).err(),
        Some("custom_source")
    );
}

#[test]
fn offers_come_from_the_public_feed_without_running_homebrew() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let offered = route::offer(&sandbox.context, &proof, Some(&feed("1.0.0", 1)));
    assert_eq!(offered.status, OfferStatus::Available);
    assert_eq!(
        offered.candidate.map(|item| item.version),
        Some("1.0.0_1".to_owned())
    );
    let current = route::offer(&sandbox.context, &proof, Some(&feed("1.0.0", 0)));
    assert_eq!(current.status, OfferStatus::Current);
    for wrong in [
        feed("2.0.0", 0).replace("\"gh\"", "\"hg\""),
        feed("2.0.0", 0).replace("homebrew/core", "me/tap"),
        feed("2.0.0", 0).replace(CHECKSUM, "abc"),
        feed("2.0.0-rc1", 0),
        feed("2.0.0", 0).replace("\"disabled\":false", "\"disabled\":true"),
    ] {
        assert!(offer(&proof, &wrong).is_err(), "{wrong}");
    }
    assert_eq!(sandbox.calls(""), 0);
}

#[test]
fn only_a_pin_on_a_changed_package_stops_the_update() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let approved = candidate(&proof, "2.0.0");
    sandbox.write("brew/var/homebrew/pinned/poppler", "");
    assert!(preview(&sandbox.context, &proof, &approved).is_ok());
    sandbox.write("brew/var/homebrew/pinned/gh", "");
    let pinned = sandbox.identified(ToolId::GitHubCli, "brew/bin/gh");
    assert!(pinned.pinned);
    assert_eq!(
        preview(&sandbox.context, &pinned, &approved).map_err(|failure| failure.code),
        Err("pinned")
    );
    let offered = route::offer(&sandbox.context, &pinned, Some(&feed("2.0.0", 0)));
    assert_eq!(offered.status, OfferStatus::Pinned);
}

#[test]
fn a_preview_for_another_version_is_not_accepted() {
    let sandbox = Sandbox::new();
    let proof = sandbox.github();
    let code = |version: &str| {
        preview(&sandbox.context, &proof, &candidate(&proof, version))
            .map(|changes| changes.len())
            .map_err(|failure| failure.code)
    };
    assert_eq!(code("2.0.0"), Ok(1));
    assert_eq!(code("2.0.1"), Err("version_changed"));
    sandbox.write("brew/preview", "");
    assert_eq!(code("2.0.0"), Err("version_changed"));
}

/// D2: Homebrew returns `"auto_updates": null` for Codex.
#[test]
fn a_cask_with_null_fields_is_identified_offered_and_previewed() {
    let sandbox = Sandbox::new();
    sandbox.homebrew();
    let program = sandbox.script(
        "brew/Caskroom/codex/1.0.0/bin/codex",
        "echo codex-cli 1.0.0",
    );
    sandbox.link(program, "brew/bin/codex");
    sandbox.write(
        "brew/Caskroom/codex/.metadata/INSTALL_RECEIPT.json",
        r#"{"installed_on_request":true,"source":{"tap":"homebrew/cask","version":"1.0.0"},
            "uninstall_artifacts":[{"binary":["bin/codex"]}]}"#,
    );
    let proof = sandbox.identified(ToolId::Codex, "brew/bin/codex");
    assert_eq!(proof.installer, InstallerKind::HomebrewCask);
    let item = format!(
        r#"{{"token":"codex","tap":"homebrew/cask","version":"2.0.0","sha256":"{CHECKSUM}",
            "auto_updates":null,"disabled":false,"installed":"1.0.0","pinned":null}}"#
    );
    let offered = route::offer(&sandbox.context, &proof, Some(&item));
    assert_eq!(offered.status, OfferStatus::Available);
    let approved = offered.candidate.expect("candidate");
    sandbox.write("brew/info", &format!(r#"{{"casks":[{item}]}}"#));
    sandbox.write(
        "brew/preview",
        "==> Would upgrade 1 requested outdated package\ncodex 1.0.0 -> 2.0.0\n",
    );
    let changes = preview(&sandbox.context, &proof, &approved).expect("preview");
    assert_eq!(changes.len(), 1);
    let identified = route::identify(
        &sandbox.context,
        &sandbox.input(ToolId::Codex, "brew/bin/codex"),
    );
    assert!(!identified.auto_install_enabled);
    assert!(identified.command[0].ends_with("brew/bin/brew"));
    assert_eq!(identified.command[1..], ["upgrade", "--cask", "codex"]);
}
