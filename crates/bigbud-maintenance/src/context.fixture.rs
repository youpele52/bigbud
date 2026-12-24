//! A disposable home folder and Homebrew prefix for tests. Never touches real installs.

use super::{Context, Limits, search_path};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static NEXT: AtomicU64 = AtomicU64::new(0);

pub(crate) struct Sandbox {
    pub root: PathBuf,
    pub context: Context,
}

impl Sandbox {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "bigbud-maintenance-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(root.join("home")).expect("sandbox home");
        let root = root.canonicalize().expect("canonical sandbox");
        let home = root.join("home");
        let env = [
            ("HOME".to_owned(), home.display().to_string()),
            (
                "PATH".to_owned(),
                search_path(home.join(".local/bin").to_str()),
            ),
        ];
        let context = Context {
            home: Some(home),
            env: env.into(),
            tool_homes: Vec::new(),
            prefixes: vec![root.join("brew")],
            qualify: None,
            limits: Limits {
                identify: Duration::from_secs(10),
                service: Duration::from_millis(500),
                ..Limits::default()
            },
        };
        Self { root, context }
    }

    pub fn write(&self, relative: &str, data: &str) -> PathBuf {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("fixture folder");
        std::fs::write(&path, data).expect("fixture file");
        path
    }

    #[cfg(unix)]
    pub fn script(&self, relative: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = self.write(relative, &format!("#!/bin/sh\n{body}\n"));
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .expect("executable fixture");
        path
    }

    #[cfg(unix)]
    pub fn link(&self, target: impl AsRef<Path>, relative: &str) -> PathBuf {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("fixture folder");
        if path.symlink_metadata().is_ok() {
            std::fs::remove_file(&path).expect("replace link");
        }
        std::os::unix::fs::symlink(target, &path).expect("fixture link");
        path
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
