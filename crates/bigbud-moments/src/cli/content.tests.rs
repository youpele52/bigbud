use std::fs;
use std::path::PathBuf;

use super::*;

const MOMENT: &str = r#"
id = "hello"
slot = "home"
[window]
from = "2027-01-01T00:00:00Z"
to = "2027-01-02T00:00:00Z"
timezone = "utc"
[message]
title = "Hello"
"#;

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("bigbud-moments-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn write(&self, name: &str, text: &str) {
        fs::write(self.0.join(name), text).expect("write content file");
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn loads_moments_and_retired_ids() {
    let dir = TempDir::new("loads");
    dir.write("hello.toml", MOMENT);
    dir.write("_retired.toml", "ids = [\"old-one\"]\n");
    dir.write("notes.md", "ignored");
    let set = load_dir(&dir.0, &Rules::REMOTE_CONTENT, true).expect("load content");
    assert_eq!(set.moments.len(), 1);
    assert_eq!(set.retired_ids, ["old-one"]);
}

#[test]
fn rejects_mismatched_names_reserved_files_and_invalid_moments() {
    let dir = TempDir::new("rejects");
    dir.write("other.toml", MOMENT);
    dir.write("_retired.toml", "ids = []\n");
    dir.write(
        "bad.toml",
        &MOMENT.replace("hello", "bad").replace("Hello", ""),
    );
    let error = load_dir(&dir.0, &Rules::BUNDLED_CONTENT, false)
        .expect_err("content must be rejected")
        .to_string();
    assert!(error.contains("file name must be `hello.toml`"), "{error}");
    assert!(error.contains("unexpected reserved file"), "{error}");
    assert!(error.contains("moment.message.title"), "{error}");
}
