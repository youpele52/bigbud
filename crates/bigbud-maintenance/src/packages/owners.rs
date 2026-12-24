use super::discover::Owned;
use crate::context::Context;
use crate::evidence::{digest_of, read_json};
use crate::protocol::InstallerKind;
use std::path::{Path, PathBuf};

struct Layout {
    installer: InstallerKind,
    label: &'static str,
    /// Where the manager keeps its one global project.
    folder: &'static str,
    program: &'static str,
}

const LAYOUTS: [Layout; 2] = [
    Layout {
        installer: InstallerKind::GlobalBun,
        label: "Bun",
        folder: "install/global",
        program: "bun",
    },
    Layout {
        installer: InstallerKind::GlobalYarn,
        label: "Yarn",
        folder: "yarn/global",
        program: "yarn",
    },
];

pub(super) fn discover(
    context: &Context,
    manager: Option<&str>,
    target: &Path,
    package: &str,
) -> Option<Result<Owned, &'static str>> {
    LAYOUTS.iter().find_map(|layout| {
        let global = target
            .ancestors()
            .find(|path| path.ends_with(layout.folder))?;
        Some(prove(context, layout, manager, global, target, package))
    })
}

fn prove(
    context: &Context,
    layout: &Layout,
    manager: Option<&str>,
    global: &Path,
    target: &Path,
    package: &str,
) -> Result<Owned, &'static str> {
    let root = global
        .join("node_modules")
        .join(package)
        .canonicalize()
        .map_err(|_| "source_unverified")?;
    let wanted = requested(global, package).ok_or("source_unverified")?;
    if !root.starts_with(global) || !target.starts_with(&root) {
        return Err("source_unverified");
    }
    let home = global
        .parent()
        .and_then(Path::parent)
        .ok_or("custom_location")?;
    let manager = find_manager(context, layout, manager, home).ok_or("custom_location")?;
    Ok(Owned {
        installer: layout.installer,
        label: layout.label,
        identity: format!("{}:{}", layout.program, manager.display()),
        evidence: digest_of(&wanted)?,
        manager,
        prefix: global.to_path_buf(),
        root,
        reason: None,
        ownership_proof: "global_manifest_v1",
    })
}

/// The range the manager's own project file asks for, when it comes from a registry.
pub(super) fn requested(project: &Path, package: &str) -> Option<String> {
    let manifest = read_json(&project.join("package.json"))?;
    let range = manifest.get("dependencies")?.get(package)?.as_str()?;
    // A colon means a folder, a Git address or another registry.
    (!range.is_empty() && !range.contains(':')).then(|| range.to_owned())
}

/// Bun keeps its program in the same home as its packages. Yarn classic does not.
fn find_manager(
    context: &Context,
    layout: &Layout,
    configured: Option<&str>,
    home: &Path,
) -> Option<PathBuf> {
    let own = (layout.installer == InstallerKind::GlobalBun).then(|| home.join("bin/bun"));
    configured
        .map(PathBuf::from)
        .into_iter()
        .chain(own)
        .chain(context.find(layout.program))
        .find(|path| {
            is_program(path, layout.program)
                && (layout.installer == InstallerKind::GlobalYarn
                    || path.canonicalize().is_ok_and(|real| real.starts_with(home)))
        })
}

/// Whether this path ends at the manager itself and not at a wrapper such as Corepack.
pub(super) fn is_program(path: &Path, program: &str) -> bool {
    path.canonicalize().is_ok_and(|real| {
        real.is_file()
            && real
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    let script = [".js", ".cjs", ".mjs"]
                        .iter()
                        .find_map(|ending| name.strip_suffix(ending));
                    script.unwrap_or(name) == program
                })
    })
}
