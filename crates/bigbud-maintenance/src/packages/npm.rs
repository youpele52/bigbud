use super::discover::Owned;
use super::registry::{is_sha512, is_tarball};
use crate::evidence::{digest, digest_of, read_json, read_record};
use crate::protocol::InstallerKind;
use std::path::{Path, PathBuf};

/// npm's global layout: `<prefix>/lib/node_modules/<package>`, owned by the npm beside it.
pub(super) fn discover(target: &Path, package: &str) -> Option<Result<Owned, &'static str>> {
    let root = target
        .ancestors()
        .find(|path| path.ends_with(Path::new("lib/node_modules").join(package)))?;
    let modules = root
        .ancestors()
        .find(|path| path.ends_with("lib/node_modules"))?;
    let prefix = modules.parent()?.parent()?;
    Some(prove(root, modules, prefix, package))
}

fn prove(root: &Path, modules: &Path, prefix: &Path, package: &str) -> Result<Owned, &'static str> {
    let manager = manager(modules).ok_or("custom_location")?;
    let version = read_json(&modules.join("npm/package.json"))
        .filter(|record| record.get("name").and_then(|name| name.as_str()) == Some("npm"))
        .and_then(|record| record.get("version")?.as_str().map(str::to_owned))
        .ok_or("custom_location")?;
    let record = modules.join(".package-lock.json");
    let lock = read_record(&record);
    let installed = read_json(&root.join("package.json"))
        .and_then(|record| record.get("version")?.as_str().map(str::to_owned))
        .ok_or("source_unverified")?;
    // npm writes no record for most global installs. Its own folder layout then has to do: a
    // linked package was already ruled out, because its files are not in this folder.
    let recorded = record.symlink_metadata().is_ok();
    let proven = !recorded
        || lock
            .as_deref()
            .is_some_and(|lock| from_registry(lock, package, &installed));
    Ok(Owned {
        installer: InstallerKind::GlobalNpm,
        label: "npm",
        identity: format!("npm:{version}"),
        manager,
        prefix: prefix.to_path_buf(),
        root: root.to_path_buf(),
        reason: (!proven).then_some("source_unverified"),
        ownership_proof: if recorded {
            "npm_global_install_lock_v1"
        } else {
            "npm_global_layout_v1"
        },
        evidence: digest_of(&lock.as_deref().map(digest))?,
    })
}

fn manager(modules: &Path) -> Option<PathBuf> {
    let manager = modules.join("npm/bin/npm-cli.js").canonicalize().ok()?;
    manager.starts_with(modules).then_some(manager)
}

fn from_registry(lock: &[u8], package: &str, version: &str) -> bool {
    let Ok(lock) = serde_json::from_slice::<serde_json::Value>(lock) else {
        return false;
    };
    let record = lock
        .get("packages")
        .and_then(|packages| packages.get(format!("node_modules/{package}")));
    let text = |key: &str| {
        record
            .and_then(|record| record.get(key))
            .and_then(serde_json::Value::as_str)
    };
    lock.get("lockfileVersion")
        .and_then(serde_json::Value::as_u64)
        .is_some_and(|format| format >= 2)
        && text("version") == Some(version)
        && text("resolved").is_some_and(|url| is_tarball(url, package, version))
        && text("integrity").is_some_and(is_sha512)
}
