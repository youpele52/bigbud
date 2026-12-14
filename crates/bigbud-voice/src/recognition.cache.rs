use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use transcribe_cpp::Model;

#[derive(PartialEq, Eq)]
pub(crate) struct Identity {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    #[cfg(unix)]
    inode: (u64, u64, i64, i64),
    #[cfg(not(unix))]
    created: SystemTime,
}

pub(crate) fn identity(path: &Path) -> Option<Identity> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    Some(Identity {
        path: path.to_path_buf(),
        size: meta.len(),
        modified: meta.modified().ok()?,
        #[cfg(unix)]
        inode: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        #[cfg(not(unix))]
        created: meta.created().ok()?,
    })
}

// Retain weights only. Audio, inference sessions and their cancellation state are never shared.
static WARM: Mutex<Option<(Identity, String, Model)>> = Mutex::new(None);
pub(super) fn get(stamp: &Identity, id: &str) -> Option<Model> {
    let mut slot = WARM.lock().ok()?;
    if let Some((saved, name, model)) = &*slot
        && saved == stamp
        && name == id
    {
        return Some(model.clone());
    }
    *slot = None;
    None
}
pub(super) fn retain(stamp: Identity, id: &str, model: &Model) {
    if let Ok(mut slot) = WARM.lock() {
        *slot = Some((stamp, id.to_owned(), model.clone()));
    }
}
pub(crate) fn release() {
    if let Ok(mut slot) = WARM.lock() {
        *slot = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changes_invalidate_a_stamp() {
        let file = std::env::temp_dir().join(format!("voice-identity-{}", std::process::id()));
        let handle = std::fs::File::create_new(&file).unwrap();
        let before = identity(&file);
        handle.set_len(128).unwrap();
        assert!(before.is_some() && before != identity(&file));
        drop(handle);
        std::fs::remove_file(&file).unwrap();
        assert!(identity(&file).is_none());
    }
}
