//! pnpm starts a global package through a small script that names it.
//!
//! pnpm 10 and older keep every global package in one project, `global/5`. Newer versions make
//! one project for each install below `global/v11` and keep the files in their store.

use super::discover::Owned;
use super::others;
use super::owners::{is_program, requested};
use crate::command::{Invocation, read};
use crate::context::Context;
use crate::evidence::{digest_of, read_text};
use crate::protocol::InstallerKind;
use std::fs;
use std::path::{Component, Path, PathBuf};

const SHARED: &str = "global/5";
const SEPARATE: &str = "global/v11";
const FIRST_SEPARATE_VERSION: u64 = 11;
const MAX_SCRIPT: usize = 64 * 1024;

/// What a launcher script starts, and the pnpm project that owns it.
pub(super) struct Launched {
    pub target: PathBuf,
    project: PathBuf,
}

pub(super) fn launched(launcher: &Path, package: &str) -> Option<Launched> {
    let folder = launcher.parent()?.canonicalize().ok()?;
    let script =
        read_text(launcher).filter(|text| text.len() <= MAX_SCRIPT && text.starts_with("#!"))?;
    let target = |home: &Path, layout: &str| {
        let marker = format!("{layout}/");
        let mut targets = script.match_indices(&marker).filter_map(|(at, _)| {
            let named = script.get(at..)?.split(['"', '\'', '\n']).next()?;
            let relative = Path::new(named);
            let plain = relative
                .components()
                .all(|part| matches!(part, Component::Normal(_)));
            let target = home.join(relative).canonicalize().ok()?;
            (plain && named.contains(&format!("/node_modules/{package}/")) && target.is_file())
                .then(|| (target, relative.to_path_buf()))
        });
        let first = targets.next()?;
        targets.all(|other| other == first).then_some(first)
    };
    if let Some((target, _)) = target(&folder, SHARED) {
        return Some(Launched {
            target,
            project: folder.join(SHARED),
        });
    }
    let home = folder.parent()?;
    let (target, relative) = target(home, SEPARATE)?;
    let projects = home.join(SEPARATE);
    let name = relative.strip_prefix(SEPARATE).ok()?.components().next()?;
    let project = projects.join(name).canonicalize().ok()?;
    (project.parent() == Some(projects.as_path())).then_some(Launched { target, project })
}

pub(super) fn discover(
    context: &Context,
    configured: Option<&str>,
    launched: Option<&Launched>,
    target: &Path,
    package: &str,
) -> Option<Result<Owned, &'static str>> {
    let project = match launched {
        Some(launched) => launched.project.as_path(),
        None => target.ancestors().find(|path| path.ends_with(SHARED))?,
    };
    Some(prove(context, configured, project, target, package))
}

fn prove(
    context: &Context,
    configured: Option<&str>,
    project: &Path,
    target: &Path,
    package: &str,
) -> Result<Owned, &'static str> {
    let shared = project.ends_with(SHARED);
    let prefix = if shared {
        Some(project)
    } else {
        project.parent()
    };
    let home = prefix
        .and_then(|prefix| prefix.parent()?.parent())
        .ok_or("custom_location")?;
    let wanted = requested(project, package).ok_or("source_unverified")?;
    let root = project
        .join("node_modules")
        .join(package)
        .canonicalize()
        .map_err(|_| "source_unverified")?;
    if !root.starts_with(home) || !target.starts_with(&root) {
        return Err("source_unverified");
    }
    let reason = if shared {
        // A failed update there removes the launcher of the version that worked.
        Some("pnpm_removes_failed")
    } else if others::project(project).is_none_or(|list| list.len() != 1) {
        // Updating one package of a group would remove the others.
        Some("shared_install")
    } else {
        None
    };
    let manager = find_manager(context, configured, home, shared)?;
    Ok(Owned {
        installer: InstallerKind::GlobalPnpm,
        label: "pnpm",
        identity: format!("pnpm:{}", manager.display()),
        evidence: digest_of(&wanted)?,
        manager,
        prefix: prefix.unwrap_or(project).to_path_buf(),
        root,
        reason,
        ownership_proof: "global_manifest_v1",
    })
}

/// Another major version of pnpm would install into its own layout, beside this copy.
fn find_manager(
    context: &Context,
    configured: Option<&str>,
    home: &Path,
    shared: bool,
) -> Result<PathBuf, &'static str> {
    let mut known = configured
        .map(PathBuf::from)
        .into_iter()
        .chain([home.join("pnpm"), home.join("bin/pnpm")])
        .chain(context.find("pnpm"))
        .filter(|path| is_program(path, "pnpm"))
        .peekable();
    if known.peek().is_none() {
        return Err("installer_unavailable");
    }
    known
        .find(|path| {
            major(context, path).is_some_and(|major| (major < FIRST_SEPARATE_VERSION) == shared)
        })
        .ok_or("manager_version")
}

fn major(context: &Context, manager: &Path) -> Option<u64> {
    let output = read(
        &Invocation::new(manager, &["--version"]),
        context,
        context.limits.identify,
    )
    .ok()?;
    output.text().ok()?.trim().split('.').next()?.parse().ok()
}

/// Every global package below `prefix`, with the folder it is installed in.
pub(super) fn installed(prefix: &Path) -> Option<Vec<(String, PathBuf)>> {
    let projects = if prefix.ends_with(SHARED) {
        vec![prefix.to_path_buf()]
    } else {
        // Each current install has one link. Folders without a link are left over.
        fs::read_dir(prefix)
            .ok()?
            .collect::<Result<Vec<_>, _>>()
            .ok()?
            .into_iter()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_symlink()))
            .map(|entry| entry.path())
            .collect()
    };
    let mut found = Vec::new();
    for project in projects {
        found.extend(others::project(&project)?);
    }
    Some(found)
}
