use super::fixture::release;
use super::{install, latest, others};
use crate::context::fixture::Sandbox;
use crate::protocol::{InstallerKind, OfferStatus, ToolId};
use crate::route;
use std::fs;

const CODEX: &str = "@openai/codex";

/// Why this copy cannot be updated, apart from its route not being recorded on this platform.
fn blocked(sandbox: &Sandbox, input: &crate::protocol::IdentifyInput) -> Option<String> {
    route::identify(&sandbox.context, input)
        .reason_code
        .filter(|reason| reason != "not_yet_proven")
}

#[test]
fn npm_updates_the_exact_version_in_the_same_prefix() {
    let sandbox = Sandbox::new();
    sandbox.npm_codex();
    let proof = sandbox.identified(ToolId::Codex, "npm/bin/codex");
    assert_eq!(proof.installer, InstallerKind::GlobalNpm);
    let offered = route::offer(&sandbox.context, &proof, Some(&release(CODEX, "1.1.0")));
    assert_eq!(offered.status, OfferStatus::Available);
    let command = install(&sandbox.context, &proof, "1.1.0")
        .expect("command")
        .argv();
    let prefix = sandbox.root.join("npm").display().to_string();
    assert_eq!(command[0], format!("{prefix}/bin/node"));
    assert_eq!(
        command[2..],
        [
            "install",
            "--global",
            "--prefix",
            prefix.as_str(),
            "@openai/codex@1.1.0"
        ]
    );
}

#[test]
fn npm_updates_a_plain_global_folder_but_not_one_its_record_contradicts() {
    for (lock, reason) in [(None, None), (Some("{}"), Some("source_unverified"))] {
        let sandbox = Sandbox::new();
        sandbox.npm_codex();
        let path = sandbox.root.join("npm/lib/node_modules/.package-lock.json");
        match lock {
            Some(text) => fs::write(&path, text).expect("bad record"),
            None => fs::remove_file(&path).expect("no record"),
        }
        let input = sandbox.input(ToolId::Codex, "npm/bin/codex");
        let identified = route::identify(&sandbox.context, &input);
        assert_eq!(blocked(&sandbox, &input).as_deref(), reason);
        let proof = identified.proof.expect("still identified");
        let offered = route::offer(&sandbox.context, &proof, Some(&release(CODEX, "1.1.0")));
        assert_eq!(offered.status, OfferStatus::Available);
    }
}

#[test]
fn pnpm_bun_and_yarn_need_their_own_global_manifest() {
    for (installer, global, manager) in [
        (InstallerKind::GlobalPnpm, "pnpm/global/5", "pnpm/pnpm"),
        (
            InstallerKind::GlobalBun,
            ".bun/install/global",
            ".bun/bin/bun",
        ),
        (
            InstallerKind::GlobalYarn,
            ".config/yarn/global",
            "home/.local/bin/yarn",
        ),
    ] {
        let sandbox = Sandbox::new();
        sandbox.script(manager, "echo 10.1.0");
        // pnpm keeps the files in its store and links them.
        let store = format!("{global}/.store/node_modules");
        sandbox.package(&store, CODEX, "codex", "1.0.0");
        sandbox.link(
            sandbox.root.join(format!("{store}/{CODEX}")),
            &format!("{global}/node_modules/{CODEX}"),
        );
        let launcher = format!("{global}/node_modules/{CODEX}/bin/cli.js");
        let input = sandbox.input(ToolId::Codex, &launcher);
        let kind = |input| route::find(&sandbox.context, input).map(|found| found.proof.installer);
        assert_eq!(kind(&input), Err("source_unverified"));
        let manifest = format!("{global}/package.json");
        sandbox.write(
            &manifest,
            r#"{"dependencies":{"@openai/codex":"link:/tmp/x"}}"#,
        );
        assert_eq!(kind(&input), Err("source_unverified"));
        sandbox.write(
            &manifest,
            r#"{"dependencies":{"@openai/codex":"^1.0.0","other":"1.0.0"}}"#,
        );
        assert_eq!(kind(&input), Ok(installer));
        let proof = sandbox.identified(ToolId::Codex, &launcher);
        let command = install(&sandbox.context, &proof, "1.1.0").expect("command");
        assert!(command.args.contains(&"@openai/codex@1.1.0".to_owned()));
        assert_eq!(
            others(&proof)
                .expect("listed")
                .into_iter()
                .collect::<Vec<_>>(),
            [("other".to_owned(), "unknown".to_owned())]
        );
    }
}

#[test]
fn follows_a_pnpm_launcher_script_to_the_package_it_names() {
    let sandbox = Sandbox::new();
    sandbox.script("pnpm/pnpm", "echo 10.1.0");
    sandbox.package("pnpm/global/5/node_modules", CODEX, "codex", "1.0.0");
    sandbox.write(
        "pnpm/global/5/package.json",
        r#"{"dependencies":{"@openai/codex":"1.0.0"}}"#,
    );
    sandbox.script(
        "pnpm/codex",
        r#"exec node "$basedir/global/5/node_modules/@openai/codex/bin/cli.js" "$@""#,
    );
    let proof = sandbox.identified(ToolId::Codex, "pnpm/codex");
    assert_eq!(proof.installer, InstallerKind::GlobalPnpm);
    assert!(proof.canonical_target.ends_with("@openai/codex/bin/cli.js"));
    let input = sandbox.input(ToolId::Codex, "pnpm/codex");
    let identified = route::identify(&sandbox.context, &input);
    assert_eq!(
        identified.reason_code.as_deref(),
        Some("pnpm_removes_failed")
    );
}

/// pnpm 11 and newer: one project for each install, with the files in pnpm's store.
#[test]
fn follows_a_newer_pnpm_launcher_into_its_store() {
    let sandbox = Sandbox::new();
    sandbox.script("home/.local/bin/pnpm", "echo 12.0.0");
    let store = "pnpm/store/v11/links/codex/1.0.0/abc/node_modules";
    sandbox.package(store, CODEX, "codex", "1.0.0");
    let project = |name: &str, dependencies: &str| {
        sandbox.write(
            &format!("pnpm/global/v11/{name}/package.json"),
            &format!(r#"{{"dependencies":{dependencies}}}"#),
        );
        sandbox.link(name, &format!("pnpm/global/v11/link-{name}"));
    };
    project("one", r#"{"@openai/codex":"1.0.0"}"#);
    project("two", r#"{"other":"1.0.0"}"#);
    sandbox.link(
        sandbox.root.join(format!("{store}/{CODEX}")),
        &format!("pnpm/global/v11/one/node_modules/{CODEX}"),
    );
    sandbox.script(
        "pnpm/bin/codex",
        r#"exec node  "$basedir_abs"/'../global/v11/link-one/node_modules/@openai/codex/bin/cli.js' "$@""#,
    );
    let proof = sandbox.identified(ToolId::Codex, "pnpm/bin/codex");
    assert_eq!(proof.installer, InstallerKind::GlobalPnpm);
    assert!(proof.canonical_target.contains("/store/v11/links/"));
    let others = others(&proof).expect("listed");
    assert_eq!(others.keys().collect::<Vec<_>>(), ["other"]);
    let command = install(&sandbox.context, &proof, "1.1.0").expect("command");
    let home = sandbox.root.join("pnpm").display().to_string();
    assert!(command.env.contains(&("PNPM_HOME", home)));

    let input = sandbox.input(ToolId::Codex, "pnpm/bin/codex");
    let reason = || route::identify(&sandbox.context, &input).reason_code;
    project("one", r#"{"@openai/codex":"1.0.0","other":"1.0.0"}"#);
    assert_eq!(reason().as_deref(), Some("shared_install"));
    sandbox.script("home/.local/bin/pnpm", "echo 10.0.0");
    assert_eq!(reason().as_deref(), Some("manager_version"));
}

#[test]
fn a_package_from_another_registry_is_not_updated() {
    let sandbox = Sandbox::new();
    sandbox.npm_codex();
    let input = sandbox.input(ToolId::Codex, "npm/bin/codex");
    let reason = || blocked(&sandbox, &input);
    for (settings, expected) in [
        ("registry=https://registry.npmjs.org/", None),
        ("@other:registry=https://example.com", None),
        (
            "@openai:registry=https://example.com",
            Some("custom_source"),
        ),
        (
            "registry = \"https://example.com/npm\"",
            Some("custom_source"),
        ),
    ] {
        sandbox.write("home/.npmrc", settings);
        assert_eq!(reason().as_deref(), expected, "{settings}");
    }
}

#[test]
fn each_manager_is_asked_for_its_own_registry_setting() {
    use crate::protocol::InstallerKind::{GlobalBun, GlobalNpm, GlobalPnpm, GlobalYarn};
    for (installer, file, other, public) in [
        (
            GlobalBun,
            "home/.bunfig.toml",
            "[install]\nregistry = \"https://example.com/npm\"",
            "# https://example.com\nregistry = \"https://registry.npmjs.org\"",
        ),
        (
            GlobalYarn,
            "home/.yarnrc",
            "\"@openai:registry\" \"https://example.com\"",
            "registry \"https://registry.yarnpkg.com\"\nhttps-proxy \"http://example.com\"",
        ),
        (
            GlobalPnpm,
            "home/.config/pnpm/config.yaml",
            "registry: https://example.com",
            "registry: https://registry.npmjs.org/",
        ),
    ] {
        let sandbox = Sandbox::new();
        let replaced = |installer| {
            super::registry::is_replaced(&sandbox.context, installer, &sandbox.root, CODEX)
        };
        sandbox.write(file, public);
        assert!(!replaced(installer), "{file}");
        sandbox.write(file, other);
        assert!(replaced(installer) && !replaced(GlobalNpm), "{file}");
    }
}

#[test]
fn a_release_must_name_the_exact_package_with_valid_integrity() {
    let good = release(CODEX, "1.1.0");
    assert_eq!(
        latest(CODEX, &good).map(|(version, _)| version),
        Ok("1.1.0".to_owned())
    );
    for bad in [
        release("@opencode/cli", "1.1.0"),
        release(CODEX, "1.1.0-beta.1"),
        good.replace("AAAA", "!!!!"),
        good.replace("registry.npmjs.org", "example.com"),
        "{}".to_owned(),
    ] {
        assert!(latest(CODEX, &bad).is_err(), "{bad}");
    }
}

#[test]
fn scoop_is_recognized_and_stays_manual() {
    let sandbox = Sandbox::new();
    sandbox.write("apps/scoop/current/bin/scoop.ps1", "fixture");
    sandbox.write("shims/gh.exe", "shim");
    let program = sandbox.write("apps/gh/1.0.0/bin/gh.exe", "fixture");
    sandbox.write(
        "apps/gh/1.0.0/manifest.json",
        r#"{"version":"1.0.0","bin":"bin/gh.exe"}"#,
    );
    sandbox.link("1.0.0", "apps/gh/current");
    let input = sandbox.input(ToolId::GitHubCli, "shims/gh.exe");
    let reason = || route::identify(&sandbox.context, &input).reason_code;
    assert_eq!(reason().as_deref(), Some("source_unverified"));
    sandbox.write(
        "shims/gh.shim",
        &format!("path = \"{}\"", program.display()),
    );
    assert_eq!(reason().as_deref(), Some("windows_manual"));
}

#[test]
fn a_manager_is_known_by_the_file_behind_its_command() {
    let sandbox = Sandbox::new();
    for (file, known) in [
        ("a/pnpm", true),
        ("b/pnpm.cjs", true),
        ("c/pnpm.mjs", true),
        ("d/corepack.js", false),
    ] {
        let path = sandbox.script(file, "exit 0");
        assert_eq!(super::owners::is_program(&path, "pnpm"), known, "{file}");
    }
}
