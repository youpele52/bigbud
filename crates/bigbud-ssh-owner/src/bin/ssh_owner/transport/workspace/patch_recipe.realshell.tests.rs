//! Regression (4e45c7cfa7, "Fixed remote saves on Linux hosts without acl and attr"): the
//! actual patch recipe, begin → part → compose → seal → commit under `/bin/sh`, on a host
//! PATH with no `getfacl` and no `getfattr`, so the metadata check is the real python3
//! `os.listxattr` snippet. Runs on Linux and macOS; skipped (loudly) only without python3.
//!
//! macOS has no `os.listxattr`, so there `python3` is a thin shim that supplies one from
//! `/usr/bin/xattr` (minus `com.apple.provenance`) and then runs the recipe's own snippet
//! unchanged.

use super::hostbin::{HostBin, patch_save};
use super::*;
use std::path::PathBuf;

const SHIM: &str = r#"import os, subprocess, sys
if not hasattr(os, "listxattr"):
    def listxattr(path, follow_symlinks=True):
        r = subprocess.run(["/usr/bin/xattr", "-s", path], capture_output=True, text=True)
        if r.returncode:
            raise OSError(5, r.stderr)
        # macOS stamps every new file with this; the recipe's Darwin branch ignores it too.
        return [n for n in r.stdout.split() if n != "com.apple.provenance"]
    os.listxattr = listxattr
code = sys.argv.pop(1)
exec(compile(code, "<recipe>", "exec"))"#;

/// This machine's python3, if it really runs.
fn real_python3() -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from))
        .map(|folder| folder.join("python3"))
        .find(|python| {
            Command::new(python)
                .args(["-I", "-c", "pass"])
                .output()
                .is_ok_and(|output| output.status.success())
        })
}

/// A host with real tools, no getfacl/getfattr, and this machine's python3 (shimmed on macOS).
fn python3_host() -> Option<HostBin> {
    let Some(python) = real_python3() else {
        eprintln!("SKIPPED: python3 is absent on this machine; the python3 fallback is untested");
        return None;
    };
    let bin = HostBin::linux();
    let python = python.to_str().unwrap().to_owned();
    if cfg!(target_os = "linux") {
        std::os::unix::fs::symlink(&python, bin.dir.join("python3")).unwrap();
    } else {
        // `python3 -I -c CODE FILE` → the real python3 runs SHIM with CODE and FILE.
        let shim = bin.dir.join("listxattr_shim.py");
        fs::write(&shim, SHIM).unwrap();
        bin.stub(
            "python3",
            &format!(
                "[ \"$1 $2\" = \"-I -c\" ] || exit 9\nexec '{python}' -I '{}' \"$3\" \"$4\"",
                shim.display()
            ),
        );
    }
    Some(bin)
}

/// Puts a user extended attribute on `path`; false when this filesystem can't hold one.
fn add_user_xattr(path: &std::path::Path) -> bool {
    let status = if cfg!(target_os = "linux") {
        Command::new(real_python3().unwrap())
            .args([
                "-I",
                "-c",
                "import os, sys; os.setxattr(sys.argv[1], 'user.bigbud.test', b'1')",
            ])
            .arg(path)
            .status()
    } else {
        Command::new("/usr/bin/xattr")
            .args(["-w", "com.bigbud.test", "1"])
            .arg(path)
            .status()
    };
    status.is_ok_and(|status| status.success())
}

#[test]
fn regression_real_recipe_saves_a_plain_file_with_python3_and_no_acl_or_attr_tools() {
    let Some(bin) = python3_host() else { return };
    let fixture = Fixture::new();
    fs::write(fixture.0.join("notes.txt"), b"hello\n").unwrap();
    let answers = patch_save(&bin, &fixture, "notes.txt", b"hello\n", 5, b" world");
    let result = b"hello world\n";
    assert_eq!(
        answers,
        vec![
            Some(Answer::Ok(0)),
            Some(Answer::Ok(6)),
            Some(Answer::Ok(result.len() as u64)),
            Some(Answer::Ok(result.len() as u64)),
            Some(Answer::Saved(hex(result))),
        ]
    );
    assert_eq!(fs::read(fixture.0.join("notes.txt")).unwrap(), result);
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}

#[test]
fn regression_real_recipe_still_refuses_a_file_with_a_user_xattr_via_python3() {
    let Some(bin) = python3_host() else { return };
    let fixture = Fixture::new();
    let path = fixture.0.join("notes.txt");
    fs::write(&path, b"hello\n").unwrap();
    if !add_user_xattr(&path) {
        eprintln!("SKIPPED: this filesystem can't hold a user extended attribute");
        return;
    }
    let answers = patch_save(&bin, &fixture, "notes.txt", b"hello\n", 5, b" world");
    assert_eq!(answers, vec![Some(Answer::Refused(Refused::Attributes))]);
    assert_eq!(fs::read(&path).unwrap(), b"hello\n");
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}

#[test]
fn regression_real_recipe_refuses_host_tool_and_writes_nothing_without_python3() {
    // Always runs: no getfacl, no getfattr, no python3 is the one host that must be refused.
    let bin = HostBin::linux();
    let fixture = Fixture::new();
    let path = fixture.0.join("notes.txt");
    fs::write(&path, b"hello\n").unwrap();
    let answers = patch_save(&bin, &fixture, "notes.txt", b"hello\n", 5, b" world");
    assert_eq!(answers, vec![Some(Answer::Refused(Refused::HostTool))]);
    assert_eq!(fs::read(&path).unwrap(), b"hello\n");
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}
