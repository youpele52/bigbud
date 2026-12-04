//! A fake host for the patch recipe: a PATH directory holding only the tools a test chooses.
//!
//! The recipe sets `PATH=/usr/bin:/bin`; these tests swap that line for a private folder of
//! symlinks to this machine's real tools, minus `getfacl`, `getfattr` and `python3`, plus stubs
//! (`uname` answering `Linux`, so the Linux metadata branch runs on macOS too). `command -v`
//! then sees exactly the host the test describes, as on a minimal Debian/Alpine install.

use super::super::super::tests::Fixture;
use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

/// Everything the recipe (and its path walk) runs, except the metadata tools under test.
const TOOLS: &[&str] = &[
    "awk",
    "cat",
    "chgrp",
    "chmod",
    "dd",
    "df",
    "find",
    "head",
    "id",
    "ls",
    "mkdir",
    "mv",
    "openssl",
    "perl",
    "rm",
    "rmdir",
    "sed",
    "sha256sum",
    "shasum",
    "sleep",
    "stat",
    "sync",
    "tail",
    "touch",
    "tr",
    "wc",
    "xattr",
];

pub(super) struct HostBin {
    _home: Fixture,
    pub(super) dir: PathBuf,
}

impl HostBin {
    /// Real tools only: no `getfacl`, no `getfattr`, no `python3`; `uname` says `Linux`.
    pub(super) fn linux() -> Self {
        let home = Fixture::new();
        let dir = home.0.join("bin");
        fs::create_dir(&dir).unwrap();
        for tool in TOOLS {
            if let Some(real) = ["/usr/bin", "/bin"]
                .iter()
                .map(|folder| Path::new(folder).join(tool))
                .find(|path| path.exists())
            {
                symlink(real, dir.join(tool)).unwrap();
            }
        }
        let bin = Self { _home: home, dir };
        bin.stub("uname", "echo Linux");
        bin
    }

    /// A `#!/bin/sh` script named `name` running `body`.
    pub(super) fn stub(&self, name: &str, body: &str) {
        let path = self.dir.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// Runs one step with this folder as the host's whole PATH.
    pub(super) fn run(&self, root: &str, relative: &str, step: &Step<'_>) -> Option<Answer> {
        let recipe = step.command(root, relative, ID);
        assert!(recipe.contains("PATH=/usr/bin:/bin"));
        let path = self.dir.to_str().unwrap();
        assert!(!path.contains('\''), "{path}");
        let recipe = recipe.replacen("PATH=/usr/bin:/bin", &format!("PATH={path}"), 1);
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &recipe]);
        let output = process::run_with_input(
            command,
            Instant::now() + step.timeout(),
            ANSWER_LIMIT,
            step.input(),
        )
        .unwrap_or_else(|_| panic!("the recipe could not run"));
        assert_eq!(
            output.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        parse(&output.stdout)
    }
}

/// Every answer of a real begin → part → compose → seal → commit inserting `insert` at
/// `offset` of `base`, stopping at the first refusal. The last answer decides the outcome.
pub(super) fn patch_save(
    bin: &HostBin,
    fixture: &Fixture,
    relative: &str,
    base: &[u8],
    offset: usize,
    insert: &[u8],
) -> Vec<Option<Answer>> {
    let root = fixture.root();
    let mut result = base[..offset].to_vec();
    result.extend_from_slice(insert);
    result.extend_from_slice(&base[offset..]);
    let (base_hash, result_hash) = (hex(base), hex(&result));
    let copies = [
        Copy {
            from_base: true,
            start: 0,
            length: offset as u64,
        },
        Copy {
            from_base: false,
            start: 0,
            length: insert.len() as u64,
        },
        Copy {
            from_base: true,
            start: offset as u64,
            length: (base.len() - offset) as u64,
        },
    ];
    let lock = lock_name(relative);
    let steps = [
        Step::Begin {
            resume: false,
            needed_kib: 1,
            base_size: base.len() as u64,
        },
        Step::Part {
            held: 0,
            data: insert,
        },
        Step::Compose {
            staged: 0,
            copies: &copies,
        },
        Step::Seal {
            result_size: result.len() as u64,
            result_sha256: &result_hash,
            base_sha256: &base_hash,
        },
        Step::Commit {
            base_sha256: &base_hash,
            result_sha256: &result_hash,
            result_size: result.len() as u64,
            lock: &lock,
        },
    ];
    let mut answers = Vec::new();
    for step in &steps {
        let answer = bin.run(root, relative, step);
        let go_on = matches!(answer, Some(Answer::Ok(_)));
        answers.push(answer);
        if !go_on {
            break;
        }
    }
    answers
}
