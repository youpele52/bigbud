//! Reads authored content: one TOML file per moment, named `<id>.toml`.
//! `remote/` may also hold `_retired.toml` (`ids = [...]`), the source of the
//! feed's `retiredIds`.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use bigbud_moments::model::Moment;
use bigbud_moments::validate::{Rules, validate_moment};
use serde::Deserialize;

pub const REMOTE_DIR: &str = "remote";
pub const BUNDLED_DIR: &str = "bundled";
const RETIRED_FILE: &str = "_retired.toml";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RetiredFile {
    ids: Vec<String>,
}

/// A content folder's moments (validated one by one) and retired ids.
#[derive(Debug, Default)]
pub struct ContentSet {
    pub moments: Vec<Moment>,
    pub retired_ids: Vec<String>,
}

fn toml_files(dir: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let entries = fs::read_dir(dir).with_context(|| format!("reading {}", dir.display()))?;
    let mut files = Vec::new();
    for entry in entries {
        let path = entry
            .with_context(|| format!("listing {}", dir.display()))?
            .path();
        if path
            .extension()
            .is_some_and(|extension| extension == "toml")
        {
            files.push(path);
        }
    }
    files.sort();
    Ok(files)
}

fn read_toml<T: for<'de> Deserialize<'de>>(path: &Path) -> anyhow::Result<T> {
    let text = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))
}

/// Reads only `_retired.toml` from a folder; absent means no retired ids.
pub fn load_retired(dir: &Path) -> anyhow::Result<Vec<String>> {
    let path = dir.join(RETIRED_FILE);
    if !path.exists() {
        return Ok(Vec::new());
    }
    Ok(read_toml::<RetiredFile>(&path)?.ids)
}

/// Loads and validates every moment file in `dir` with `rules`. Collects all
/// file errors before failing so one run reports everything.
pub fn load_dir(dir: &Path, rules: &Rules, allow_retired: bool) -> anyhow::Result<ContentSet> {
    let mut set = ContentSet::default();
    let mut errors = Vec::new();
    let mut ids = HashSet::new();
    for path in toml_files(dir)? {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        if name == RETIRED_FILE && allow_retired {
            continue;
        }
        if name.starts_with('_') {
            errors.push(format!("{}: unexpected reserved file", path.display()));
            continue;
        }
        let moment: Moment = match read_toml(&path) {
            Ok(moment) => moment,
            Err(error) => {
                errors.push(format!("{error:#}"));
                continue;
            }
        };
        if name != format!("{}.toml", moment.id) {
            errors.push(format!(
                "{}: file name must be `{}.toml`",
                path.display(),
                moment.id
            ));
        }
        if !ids.insert(moment.id.clone()) {
            errors.push(format!("{}: duplicate id `{}`", path.display(), moment.id));
        }
        if let Err(error) = validate_moment(&moment, rules) {
            for issue in error.issues {
                errors.push(format!("{}: {issue}", path.display()));
            }
        }
        set.moments.push(moment);
    }
    if allow_retired {
        set.retired_ids = load_retired(dir)?;
    }
    if !errors.is_empty() {
        bail!(
            "{} content problem(s):\n{}",
            errors.len(),
            errors.join("\n")
        );
    }
    Ok(set)
}

#[cfg(test)]
#[path = "content.tests.rs"]
mod tests;
