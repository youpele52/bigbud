use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{InstallationProof, SOURCE, SUPPORTED, ToolId, discover};

static NEXT: AtomicU64 = AtomicU64::new(0);

pub(crate) fn make(tool: ToolId) -> (PathBuf, InstallationProof) {
    let spec = SUPPORTED
        .iter()
        .find(|spec| spec.tool == tool)
        .expect("supported fixture tool");
    let root_dir = std::env::temp_dir().join(format!(
        "bigbud-npm-fixture-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let prefix = root_dir.join("prefix");
    let global_root = prefix.join("lib/node_modules");
    let manager = global_root.join("npm/bin/npm-cli.js");
    let manager_package = global_root.join("npm/package.json");
    let package_dir = global_root.join(spec.package);
    let binary = package_dir.join("bin/cli.js");
    fs::create_dir_all(manager.parent().expect("fixture manager parent")).expect("manager dirs");
    fs::create_dir_all(package_dir.join("bin")).expect("package dirs");
    fs::create_dir_all(prefix.join("bin")).expect("global bin dir");
    fs::write(&manager, b"fixture npm-cli").expect("manager fixture");
    fs::write(&manager_package, r#"{"name":"npm","version":"10.0.0"}"#).expect("manager record");
    fs::write(
        package_dir.join("package.json"),
        format!(
            r#"{{"name":"{}","version":"1.0.0","bin":{{"{}":"bin/cli.js"}}}}"#,
            spec.package, spec.bin
        ),
    )
    .expect("package record");
    fs::write(&binary, b"fixture cli").expect("binary fixture");
    let integrity = format!("sha512-{}==", "A".repeat(86));
    let unscoped = spec
        .package
        .rsplit('/')
        .next()
        .expect("scoped fixture package");
    let tarball = format!("{SOURCE}{}/-/{unscoped}-1.0.0.tgz", spec.package);
    fs::write(
        global_root.join(".package-lock.json"),
        format!(
            r#"{{"lockfileVersion":3,"packages":{{"node_modules/{}":{{"name":"{}","version":"1.0.0","resolved":"{}","integrity":"{}"}}}}}}"#,
            spec.package, spec.package, tarball, integrity
        ),
    )
    .expect("global lock record");
    #[cfg(unix)]
    let launcher = {
        let path = prefix.join("bin").join(spec.bin);
        std::os::unix::fs::symlink(&binary, &path).expect("launcher fixture symlink");
        path
    };
    #[cfg(windows)]
    let launcher = binary.clone();
    let proof = discover(tool, &launcher, &manager).expect("fixture global npm proof");
    (root_dir, proof)
}
