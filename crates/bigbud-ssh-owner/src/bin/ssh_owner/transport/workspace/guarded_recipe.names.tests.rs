#![allow(clippy::unwrap_used, clippy::expect_used)]
//! D10 end to end without SSH: the exact remote command line from [`StagedWrite::command`] is
//! parsed by each local POSIX shell a host may use as its login shell, and the guarded recipe
//! then saves files with tricky names in a disposable folder, byte for byte.

use super::*;
use sha2::Digest;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

const OP: &str = "00112233445566778899aabbccddeeff";

const TRICKY: &[&str] = &[
    "My Notes \u{fc} \u{2014} $(x).txt",
    "it's \"quoted\" `id`; rm -rf x && y | z",
    "$HOME ${PATH} $1 ~ %s",
    "line\nbreak\ttab.txt",
    "-leading-dash",
    "--",
    "\u{1f600} emoji.txt",
    "caf\u{e9}.txt",
    "cafe\u{301}.txt",
    "*?[glob] ~user !bang",
];

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let base = std::env::temp_dir().canonicalize().unwrap();
        let path = base.join(format!(
            "bigbud-d10-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn digest(bytes: &[u8]) -> Sha256Bytes {
    sha2::Sha256::digest(bytes).into()
}

fn shells() -> Vec<&'static str> {
    ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash"]
        .into_iter()
        .filter(|shell| Path::new(shell).exists())
        .collect()
}

fn save_through(shell: &str, root: &str, path: &str, base: &[u8], new: &[u8]) -> Outcome {
    let (base, attempted) = (digest(base), digest(new));
    let write = StagedWrite {
        root,
        path,
        operation_id: OP,
        base: &base,
        attempted: &attempted,
        bytes: new,
    };
    let command = write.command(Some(Path::new(root))).unwrap();
    // `ssh host <command>` hands the string to the login shell's `-c`.
    let mut child = Command::new(shell)
        .args(["-c", &command])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(new).unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        "",
        "{shell} {path:?}"
    );
    write.decode(process::Output {
        status: output.status,
        stdout: output.stdout,
        stderr: output.stderr,
        truncated: false,
    })
}

#[test]
fn tricky_names_survive_each_login_shell_and_save_exactly() {
    let folder = Folder::new();
    // The root itself has spaces, a quote and a `$(...)`.
    let root_path = folder.0.join("it's a root $(exit 9)");
    fs::create_dir(&root_path).unwrap();
    let root = root_path.to_str().unwrap();
    for shell in shells() {
        for (index, name) in TRICKY.iter().enumerate() {
            // One folder each: APFS treats NFC and NFD spellings as one name.
            let dir = format!("{} case {index}", shell.rsplit('/').next().unwrap());
            fs::create_dir(root_path.join(&dir)).unwrap();
            fs::write(root_path.join(&dir).join(name), b"old\n").unwrap();
            let path = format!("{dir}/{name}");
            let outcome = save_through(shell, root, &path, b"old\n", b"new \xc3\xbc\n");
            assert!(
                matches!(outcome, Outcome::Saved { .. }),
                "{shell} {name:?}: {outcome:?}"
            );
            let listed = fs::read_dir(root_path.join(&dir))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_encoded_bytes())
                .collect::<Vec<_>>();
            // Exactly the stored bytes, no lock or stage left behind, no sibling created.
            assert_eq!(listed, [name.as_bytes().to_vec()], "{shell} {name:?}");
            assert_eq!(
                fs::read(root_path.join(&path)).unwrap(),
                b"new \xc3\xbc\n",
                "{shell} {name:?}"
            );
        }
    }
}

#[test]
fn the_recipe_itself_refuses_reserved_and_overlong_names() {
    let folder = Folder::new();
    let root = folder.0.to_str().unwrap();
    let overlong = format!("{}a", "\u{96ea}".repeat(85));
    for name in [".bigbud-lock-0", ".BIGBUD-edit-1", overlong.as_str()] {
        // Bypass the owner's own check to prove the recipe re-checks byte-wise.
        let (base, attempted) = (digest(b"old"), digest(b"new"));
        let write = StagedWrite {
            root,
            path: name,
            operation_id: OP,
            base: &base,
            attempted: &attempted,
            bytes: b"new",
        };
        let hex = |bytes: &Sha256Bytes| format!("{:x}", Output::<Sha256>::from(*bytes));
        let mut child = Command::new("/usr/bin/python3")
            .args(["-I", "-B", "-c", RECIPE, root, name, OP])
            .args([hex(&base), hex(&attempted), "3".into()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(b"new").unwrap();
        let output = child.wait_with_output().unwrap();
        assert_eq!(
            write.decode(process::Output {
                status: output.status,
                stdout: output.stdout,
                stderr: Vec::new(),
                truncated: false,
            }),
            Outcome::Terminal(Terminal::Request),
            "{name:?}"
        );
    }
    assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 0);
}
