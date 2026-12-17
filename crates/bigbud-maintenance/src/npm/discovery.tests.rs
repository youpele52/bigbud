use std::path::Path;

use super::{discover, fixture};
use crate::protocol::ToolId;

#[test]
fn rejects_unsupported_tools_without_inspecting_paths() {
    assert!(matches!(
        discover(
            ToolId::Cursor,
            Path::new("/fixture/launcher"),
            Path::new("/fixture/npm")
        ),
        Err("no global npm adapter is qualified for this tool"),
    ));
}

#[test]
fn rejects_a_different_global_npm_manager_from_the_selected_package_root() {
    let (root, proof) = fixture(ToolId::Codex);
    let other_manager = Path::new(proof.prefix.as_deref().expect("prefix"))
        .join("other/lib/node_modules/npm/bin/npm-cli.js");
    std::fs::create_dir_all(other_manager.parent().expect("manager parent"))
        .expect("manager fixture directory");
    std::fs::write(&other_manager, "other npm manager").expect("manager fixture");
    std::fs::write(
        other_manager
            .parent()
            .and_then(Path::parent)
            .expect("npm package directory")
            .join("package.json"),
        r#"{"name":"npm","version":"10.0.0"}"#,
    )
    .expect("manager package record");
    assert_eq!(
        discover(
            ToolId::Codex,
            Path::new(&proof.launcher_path),
            &other_manager,
        ),
        Err("selected npm manager does not own the selected global package root")
    );
    std::fs::remove_dir_all(root).expect("remove fixture tree");
}

#[test]
fn discovers_supported_scoped_global_npm_packages_from_fixture_records() {
    for tool in [
        ToolId::Codex,
        ToolId::ClaudeCode,
        ToolId::OpenCode,
        ToolId::Copilot,
        ToolId::Pi,
    ] {
        let (root, proof) = fixture(tool);
        assert_eq!(proof.installer, crate::protocol::InstallerKind::GlobalNpm);
        assert!(!proof.pinned);
        assert!(
            proof
                .source
                .as_deref()
                .is_some_and(|source| source.starts_with("https://registry.npmjs.org/"))
        );
        std::fs::remove_dir_all(root).expect("remove fixture tree");
    }
}

#[test]
fn reports_missing_lock_provenance_as_check_only() {
    let (root, mut proof) = fixture(ToolId::Codex);
    let lock = Path::new(proof.prefix.as_deref().expect("prefix"))
        .join("lib/node_modules/.package-lock.json");
    std::fs::remove_file(lock).expect("remove lock evidence");
    proof = discover(
        ToolId::Codex,
        Path::new(&proof.launcher_path),
        Path::new(proof.manager_path.as_deref().expect("manager")),
    )
    .expect("check-only discovery");
    assert!(proof.pinned);
    assert!(proof.source.is_none());
    std::fs::remove_dir_all(root).expect("remove fixture tree");
}
