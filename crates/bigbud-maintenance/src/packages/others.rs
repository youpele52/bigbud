use super::pnpm;
use crate::evidence::read_json;
use crate::protocol::{InstallationProof, InstallerKind};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Every other package this manager installed globally, with its version. Compared before and
/// after an update, because the user approved a change to one package only.
pub(crate) fn others(proof: &InstallationProof) -> Option<BTreeMap<String, String>> {
    let prefix = Path::new(proof.prefix.as_deref()?);
    let packages = match proof.installer {
        InstallerKind::GlobalNpm => {
            let modules = prefix.join("lib/node_modules");
            folders(&modules)?
                .into_iter()
                .map(|name| (name.clone(), modules.join(name)))
                .collect()
        }
        InstallerKind::GlobalPnpm => pnpm::installed(prefix)?,
        InstallerKind::GlobalBun | InstallerKind::GlobalYarn => project(prefix)?,
        _ => return None,
    };
    Some(
        packages
            .into_iter()
            .filter(|(name, _)| Some(name.as_str()) != proof.package_id.as_deref())
            .map(|(name, root)| (name, installed(&root)))
            .collect(),
    )
}

/// The packages one project file asks for, with the folder each is installed in.
pub(super) fn project(folder: &Path) -> Option<Vec<(String, PathBuf)>> {
    let manifest = read_json(&folder.join("package.json"))?;
    let names = manifest.get("dependencies")?.as_object()?.keys();
    Some(
        names
            .map(|name| (name.clone(), folder.join("node_modules").join(name)))
            .collect(),
    )
}

fn installed(root: &Path) -> String {
    root.canonicalize()
        .ok()
        .and_then(|root| read_json(&root.join("package.json")))
        .and_then(|record| record.get("version")?.as_str().map(str::to_owned))
        // Still listed, so that a package which disappears counts as a change.
        .unwrap_or_else(|| "unknown".to_owned())
}

fn folders(modules: &Path) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for path in children(modules)? {
        let name = path.file_name()?.to_str()?.to_owned();
        if name.starts_with('@') {
            for package in children(&path)? {
                names.push(format!("{name}/{}", package.file_name()?.to_str()?));
            }
        } else if !name.starts_with('.') {
            names.push(name);
        }
    }
    Some(names)
}

fn children(folder: &Path) -> Option<Vec<PathBuf>> {
    fs::read_dir(folder)
        .ok()?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<_, _>>()
        .ok()
}
