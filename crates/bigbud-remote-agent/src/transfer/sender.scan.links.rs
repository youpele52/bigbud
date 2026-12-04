use crate::workspace::WorkspaceRoot;

use super::split_parent;

pub(super) fn target_exists(workspace: &WorkspaceRoot, path: &[u8]) -> bool {
    if let Ok(file) = workspace.open_file_bytes(path) {
        return file.metadata().is_ok();
    }
    workspace.open_directory_bytes(path).is_ok()
}

pub(super) fn resolve_link_target(source_path: &[u8], target: &[u8]) -> Option<Vec<u8>> {
    if target.first() == Some(&b'/') || target.contains(&0) {
        return None;
    }
    let parent = split_parent(source_path)?.0;
    let mut components = parent
        .split(|byte| *byte == b'/')
        .filter(|component| !component.is_empty())
        .map(<[u8]>::to_vec)
        .collect::<Vec<_>>();
    for component in target.split(|byte| *byte == b'/') {
        match component {
            b"" | b"." => {}
            b".." => {
                components.pop()?;
            }
            _ => components.push(component.to_vec()),
        }
    }
    if components.is_empty() {
        return None;
    }
    let mut resolved = Vec::new();
    for component in components {
        if !resolved.is_empty() {
            resolved.push(b'/');
        }
        resolved.extend_from_slice(&component);
    }
    Some(resolved)
}

pub(super) fn path_is_within_root(path: &[u8], root: &[u8]) -> bool {
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|suffix| suffix.first() == Some(&b'/'))
}
