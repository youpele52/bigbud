//! One private folder per operation. State is replaced whole, so a crash leaves the old or the
//! new record and never half of one.

use super::record::{Operation, Record};
use crate::evidence::{digest, read_record};
use crate::protocol::StepState;
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// A worker that was just replaced may still be ending.
const LOCK_WAIT: Duration = Duration::from_secs(2);
const NAME_LENGTH: usize = 32;
const STATE: &str = "state.json";
pub(super) const SNAPSHOT: &str = "snapshot";
const OUTPUT_PREFIX: &str = "output-";

pub(super) struct Journal {
    root: PathBuf,
    /// Held for this worker's lifetime; the system releases it if the worker dies.
    _lock: File,
    live: Mutex<HashSet<(String, usize)>>,
}

/// Exclusive access to every record, plus the steps this worker is still running.
pub(super) struct Access<'a> {
    journal: &'a Journal,
    pub live: MutexGuard<'a, HashSet<(String, usize)>>,
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| elapsed.as_millis().try_into().ok())
        // A clock before 1970 only makes ages wrong, never an install repeat.
        .unwrap_or_default()
}

impl Journal {
    pub fn open(root: &Path) -> Result<Self, &'static str> {
        if !root.is_absolute() {
            return Err("state directory must be absolute");
        }
        private_folder(root).map_err(|_| "state directory is not a private folder")?;
        let root = root
            .canonicalize()
            .map_err(|_| "state directory is unavailable")?;
        let path = root.join("lock");
        if path
            .symlink_metadata()
            .is_ok_and(|metadata| !metadata.is_file())
        {
            return Err("state directory lock is not a file");
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)
            .map_err(|_| "state directory lock is unavailable")?;
        let deadline = Instant::now() + LOCK_WAIT;
        while lock.try_lock().is_err() {
            if Instant::now() >= deadline {
                return Err("another worker owns the state directory");
            }
            thread::sleep(Duration::from_millis(50));
        }
        let journal = Self {
            root,
            _lock: lock,
            live: Mutex::default(),
        };
        journal.access().remove_expired();
        Ok(journal)
    }

    pub fn access(&self) -> Access<'_> {
        Access {
            journal: self,
            // Every change is written whole, so a thread that panicked left nothing partial.
            live: self
                .live
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        }
    }

    pub fn folder(&self, operation_id: &str) -> PathBuf {
        let mut name = digest(operation_id.as_bytes());
        name.truncate(NAME_LENGTH);
        self.root.join(name)
    }
}

impl Access<'_> {
    pub fn load(&self, operation_id: &str) -> Result<Option<Operation>, &'static str> {
        let folder = self.journal.folder(operation_id);
        if folder.symlink_metadata().is_err() {
            return Ok(None);
        }
        let mut operation = read(&folder).ok_or("journal_unreadable")?;
        if operation.operation_id != operation_id {
            return Err("journal_unreadable");
        }
        if self.settle(&mut operation) {
            self.save(&operation)?;
        }
        Ok(Some(operation))
    }

    pub fn save(&self, operation: &Operation) -> Result<(), &'static str> {
        let folder = self.journal.folder(&operation.operation_id);
        write(&folder, operation).map_err(|_| "journal_unwritable")
    }

    /// Finds steps that ended without this worker seeing it. Reports whether any did.
    fn settle(&self, operation: &mut Operation) -> bool {
        let mut changed = false;
        for (index, record) in operation.steps.iter_mut().enumerate() {
            let ours = self.live.contains(&(operation.operation_id.clone(), index));
            if record.state == StepState::Running
                && !ours
                && !record.process.is_some_and(|process| process.alive())
            {
                record.interrupt();
                record.finished_at_ms = Some(now_ms());
                changed = true;
            }
        }
        changed
    }

    fn all(&self) -> Vec<(PathBuf, Option<Operation>)> {
        let Ok(entries) = fs::read_dir(&self.journal.root) else {
            return Vec::new();
        };
        entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        name.len() == NAME_LENGTH
                            && name.bytes().all(|byte| byte.is_ascii_hexdigit())
                    })
                    && path.symlink_metadata().is_ok_and(|info| info.is_dir())
            })
            .map(|path| {
                let mut operation = read(&path);
                if let Some(operation) = &mut operation {
                    self.settle(operation);
                }
                (path, operation)
            })
            .collect()
    }

    /// Whether another operation's changing command still runs for a matching record.
    pub fn other_running(&self, operation_id: &str, same: impl Fn(&Record) -> bool) -> bool {
        self.all()
            .into_iter()
            .filter_map(|(_, operation)| operation)
            .filter(|operation| operation.operation_id != operation_id)
            .flat_map(|operation| operation.steps)
            .any(|record| record.launched && record.state == StepState::Running && same(&record))
    }

    /// A newer working version makes earlier copies of the same tool unnecessary.
    pub fn drop_older_snapshots(&self, current: &Operation) {
        for (folder, operation) in self.all() {
            let older = operation.is_some_and(|operation| {
                operation.operation_id != current.operation_id
                    && operation.tool() == current.tool()
                    && !running(&operation)
            });
            if older {
                // A copy that cannot be removed now is removed with its folder after 30 days.
                let _ = remove(&folder.join(SNAPSHOT));
            }
        }
    }

    fn remove_expired(&self) {
        let oldest = now_ms().saturating_sub(KEEP_MS);
        for (folder, operation) in self.all() {
            let active = match &operation {
                Some(operation) if running(operation) => continue,
                Some(operation) => operation.last_active_ms(),
                None => changed_ms(&folder),
            };
            if active < oldest {
                let _ = remove(&folder);
            }
        }
    }

    pub fn purge(
        &self,
        operation: &Operation,
        output: bool,
        snapshot: bool,
    ) -> Result<(), &'static str> {
        if running(operation) {
            return Err("operation_running");
        }
        let folder = self.journal.folder(&operation.operation_id);
        let failed = |_| "journal_unwritable";
        if output && snapshot {
            return remove(&folder).map_err(failed);
        }
        if snapshot {
            remove(&folder.join(SNAPSHOT)).map_err(failed)?;
        }
        if output {
            for entry in fs::read_dir(&folder).map_err(failed)? {
                let entry = entry.map_err(failed)?;
                if entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(OUTPUT_PREFIX)
                {
                    fs::remove_file(entry.path()).map_err(failed)?;
                }
            }
        }
        Ok(())
    }
}

pub(super) fn output_name(index: usize) -> String {
    format!("{OUTPUT_PREFIX}{index}.log")
}

fn running(operation: &Operation) -> bool {
    operation
        .steps
        .iter()
        .any(|record| record.state == StepState::Running)
}

fn changed_ms(folder: &Path) -> u64 {
    folder
        .metadata()
        .and_then(|info| info.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|age| age.as_millis().try_into().ok())
        // Without a date the folder counts as new and stays.
        .unwrap_or_else(now_ms)
}

fn remove(path: &Path) -> std::io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn read(folder: &Path) -> Option<Operation> {
    folder
        .symlink_metadata()
        .ok()
        .filter(|info| info.is_dir())?;
    serde_json::from_slice(&read_record(&folder.join(STATE))?).ok()
}

fn write(folder: &Path, operation: &Operation) -> std::io::Result<()> {
    private_folder(folder)?;
    let next = folder.join("state.next");
    match fs::remove_file(&next) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut file = super::output::create(&next)?;
    file.write_all(&serde_json::to_vec(operation)?)?;
    file.sync_all()?;
    fs::rename(&next, folder.join(STATE))?;
    #[cfg(unix)]
    File::open(folder)?.sync_all()?;
    Ok(())
}

/// Creates the folder for this user only, or requires an existing one to be a real folder.
pub(super) fn private_folder(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match path.symlink_metadata() {
        Ok(info) if info.is_dir() => {}
        Ok(_) => return Err(std::io::Error::other("not a folder")),
        Err(_) => builder.create(path)?,
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // This also fails for a folder that belongs to another user.
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
