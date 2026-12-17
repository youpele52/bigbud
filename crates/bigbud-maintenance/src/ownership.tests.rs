use super::{Manager, RecordInput, ToolId, inventory};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("bigbud-ownership-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&path).expect("create isolated fixture directory");
        Self(path)
    }

    fn write(&self, relative: &str, data: &str) -> PathBuf {
        let path = self.0.join(relative);
        fs::create_dir_all(path.parent().expect("fixture parent")).expect("create fixture parent");
        fs::write(&path, data).expect("write fixture file");
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn requires_manager_global_manifest_and_exact_selected_command() {
    for (manager, home, bin) in [
        (Manager::Pnpm, "pnpm/global/5", "pnpm/pnpm"),
        (Manager::Bun, ".bun/install/global", ".bun/bin/bun"),
        (Manager::Yarn, ".config/yarn/global", "bin/yarn.js"),
    ] {
        let f = Fixture::new();
        let root = format!("{home}/node_modules/@openai/codex");
        let input = RecordInput {
            tool: ToolId::Codex,
            manager,
            manager_path: f.write(bin, "manager"),
            launcher_path: f.write(&format!("{root}/bin/codex.js"), "fixture"),
        };
        f.write(
            &format!("{root}/package.json"),
            r#"{"name":"@openai/codex","version":"1.0.0","bin":{"codex":"bin/codex.js"}}"#,
        );
        assert!(inventory(&input).is_none());
        f.write(
            &format!("{home}/package.json"),
            r#"{"dependencies":{"@openai/codex":"1.0.0"}}"#,
        );
        assert_eq!(inventory(&input).map(|v| v.manager), Some(manager));
        let mut other = input.clone();
        other.tool = ToolId::ClaudeCode;
        assert!(inventory(&other).is_none());
        f.write(
            &format!("{root}/package.json"),
            r#"{"name":"@openai/codex","version":"1.0.0","bin":{"codex":"../outside"}}"#,
        );
        assert!(inventory(&input).is_none());
    }
}
#[cfg(unix)]
#[test]
fn scoop_requires_actual_shim_target_and_manifest() {
    let f = Fixture::new();
    let manager_path = f.write("apps/scoop/current/bin/scoop.ps1", "fixture");
    let launcher_path = f.write("shims/gh.exe", "shim");
    let bin = f.write("apps/gh/1.0.0/bin/gh.exe", "fixture");
    f.write(
        "apps/gh/1.0.0/manifest.json",
        r#"{"version":"1.0.0","bin":"bin/gh.exe"}"#,
    );
    std::os::unix::fs::symlink("1.0.0", f.0.join("apps/gh/current")).expect("fixture link");
    let input = RecordInput {
        tool: ToolId::GitHubCli,
        manager: Manager::Scoop,
        manager_path,
        launcher_path,
    };
    assert!(inventory(&input).is_none());
    f.write("shims/gh.shim", &format!("path = \"{}\"", bin.display()));
    assert!(inventory(&input).is_some());
    f.write("shims/gh.shim", "path = \"/missing\"");
    assert!(inventory(&input).is_none());
}
