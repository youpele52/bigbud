use super::RecognitionError;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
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
struct Cache {
    generation: u64,
    weights: Option<(Identity, String, Model)>,
}
static WARM: Mutex<Cache> = Mutex::new(Cache {
    generation: 0,
    weights: None,
});
static LOADING: Mutex<()> = Mutex::new(());

pub(crate) fn generation() -> u64 {
    WARM.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .generation
}

fn current(epoch: u64) -> Result<MutexGuard<'static, Cache>, RecognitionError> {
    let slot = WARM.lock().map_err(|_| RecognitionError::Incompatible)?;
    if slot.generation != epoch {
        return Err(RecognitionError::Superseded);
    }
    Ok(slot)
}

// Only the inference and preload threads wait here. Unload must never block the control loop.
pub(crate) fn load(path: &Path, id: &str, epoch: u64) -> Result<Model, RecognitionError> {
    let _loading = LOADING.lock().map_err(|_| RecognitionError::Incompatible)?;
    check_generation(epoch)?;
    let stamp = identity(path).ok_or(RecognitionError::Incompatible)?;
    if let Some(model) = get(&stamp, id, epoch)? {
        return Ok(model);
    }
    let model = super::load_verified(
        path,
        transcribe_cpp::Backend::Auto,
        false,
        Some(id),
        Some(epoch),
    )?;
    if identity(path).as_ref() != Some(&stamp) {
        return Err(RecognitionError::Incompatible);
    }
    current(epoch)?.weights = Some((stamp, id.to_owned(), model.clone()));
    Ok(model)
}

pub(super) fn check_generation(epoch: u64) -> Result<(), RecognitionError> {
    current(epoch).map(drop)
}

fn get(stamp: &Identity, id: &str, epoch: u64) -> Result<Option<Model>, RecognitionError> {
    let mut slot = current(epoch)?;
    if let Some((saved, name, model)) = &slot.weights
        && saved == stamp
        && name == id
    {
        return Ok(Some(model.clone()));
    }
    let previous = slot.weights.take();
    drop(slot);
    drop(previous);
    Ok(None)
}

pub(crate) fn release() {
    let previous = {
        let mut slot = WARM
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        slot.generation = slot.generation.wrapping_add(1);
        slot.weights.take()
    };
    drop(previous);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unload_supersedes_even_queued_preloads_before_file_access() {
        let previous = generation();
        release();
        assert!(matches!(
            load(Path::new("missing"), "unknown", previous),
            Err(RecognitionError::Superseded)
        ));
    }

    #[test]
    fn unload_between_stat_and_cache_lookup_supersedes_the_lookup() {
        let epoch = generation();
        let stamp = identity(&std::env::current_exe().unwrap()).unwrap();
        release();
        assert!(matches!(
            get(&stamp, "whisper", epoch),
            Err(RecognitionError::Superseded)
        ));
    }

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
