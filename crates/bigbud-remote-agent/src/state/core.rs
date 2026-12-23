use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, thiserror::Error)]
pub enum AgentStateError {
    #[error("remote agent supervisor is already running")]
    AlreadyRunning,
    #[error("agent state path is a symlink")]
    Symlink,
    #[error("agent state path is not a directory")]
    NotDirectory,
    #[error("agent state path is not owned by the current user")]
    WrongOwner,
    #[error("agent state path is accessible by group or other users")]
    InsecurePermissions,
    #[error("agent state I/O failed: {0}")]
    Io(#[source] io::Error),
    #[error("system clock is before Unix epoch")]
    ClockBeforeUnixEpoch(#[source] std::time::SystemTimeError),
}

#[derive(Debug, Clone)]
pub struct AgentState {
    root: PathBuf,
    epoch: String,
}

impl AgentState {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, AgentStateError> {
        let root = root.as_ref().to_path_buf();
        if root.exists() {
            assert_secure_directory(&root)?;
        } else {
            create_private_directories(&root)?;
            set_private_permissions(&root)?;
        }
        let epoch = format_epoch()?;
        let temporary = root.join(format!(".epoch.{}.tmp", std::process::id()));
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&temporary)
            .map_err(AgentStateError::Io)?;
        file.write_all(epoch.as_bytes())
            .map_err(AgentStateError::Io)?;
        file.sync_all().map_err(AgentStateError::Io)?;
        set_private_permissions(&temporary)?;
        fs::rename(&temporary, root.join("epoch")).map_err(AgentStateError::Io)?;
        Ok(Self { root, epoch })
    }

    #[cfg(unix)]
    pub fn open_for_supervisor(root: impl AsRef<Path>) -> Result<Self, AgentStateError> {
        let root = root.as_ref().to_path_buf();
        if root.exists() {
            assert_secure_directory(&root)?;
        }
        let socket = supervisor_socket_path(&root);
        if let Ok(metadata) = fs::symlink_metadata(&socket) {
            assert_secure_socket(&metadata)?;
            if std::os::unix::net::UnixStream::connect(&socket).is_ok() {
                return Err(AgentStateError::AlreadyRunning);
            }
            fs::remove_file(&socket).map_err(AgentStateError::Io)?;
        }
        Self::open(root)
    }

    /// The state of a host that continues in a new program after an in-place upgrade: the
    /// socket is already bound and the epoch stays.
    #[cfg(unix)]
    pub(crate) fn resume(root: &Path, epoch: &str) -> Result<Self, AgentStateError> {
        assert_secure_directory(root)?;
        let stored = fs::read_to_string(root.join("epoch")).map_err(AgentStateError::Io)?;
        if stored != epoch {
            return Err(AgentStateError::Io(io::Error::new(
                io::ErrorKind::InvalidData,
                "the saved host belongs to another epoch",
            )));
        }
        Ok(Self {
            root: root.to_path_buf(),
            epoch: stored,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    pub fn operation_journal_path(&self) -> PathBuf {
        self.root.join("operations.journal")
    }
}

#[cfg(unix)]
pub(super) fn assert_secure_socket(metadata: &fs::Metadata) -> Result<(), AgentStateError> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};

    if metadata.file_type().is_symlink() {
        return Err(AgentStateError::Symlink);
    }
    if !metadata.file_type().is_socket() {
        return Err(AgentStateError::NotDirectory);
    }
    if metadata.uid() != unsafe { libc::geteuid() } {
        return Err(AgentStateError::WrongOwner);
    }
    if metadata.mode() & 0o077 != 0 {
        return Err(AgentStateError::InsecurePermissions);
    }
    Ok(())
}

pub fn supervisor_socket_path(root: impl AsRef<Path>) -> PathBuf {
    root.as_ref().join("supervisor.sock")
}

fn format_epoch() -> Result<String, AgentStateError> {
    format_epoch_at(SystemTime::now())
}

fn format_epoch_at(now: SystemTime) -> Result<String, AgentStateError> {
    now.duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos().to_string())
        .map_err(AgentStateError::ClockBeforeUnixEpoch)
}

use bigbud_terminal::private_dir::{self, DirectoryError};
impl From<DirectoryError> for AgentStateError {
    fn from(error: DirectoryError) -> Self {
        match error {
            DirectoryError::Symlink => Self::Symlink,
            DirectoryError::NotDirectory => Self::NotDirectory,
            DirectoryError::WrongOwner => Self::WrongOwner,
            DirectoryError::InsecurePermissions => Self::InsecurePermissions,
            DirectoryError::Io(error) => Self::Io(error),
        }
    }
}
pub(crate) fn assert_secure_directory(path: &Path) -> Result<(), AgentStateError> {
    Ok(private_dir::assert_secure_directory(path)?)
}
pub(crate) fn create_private_directories(path: &Path) -> Result<(), AgentStateError> {
    Ok(private_dir::create_private_directories(path)?)
}
pub(crate) fn set_private_permissions(path: &Path) -> Result<(), AgentStateError> {
    Ok(private_dir::set_private_permissions(path)?)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    #[test]
    fn creates_private_state_and_rotates_epoch() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("bigbud-state-{suffix}"));
        let state = AgentState::open(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("epoch")).unwrap(),
            state.epoch()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&root).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn creates_missing_ancestors_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!("bigbud-state-home-{suffix}"));
        fs::create_dir(&home).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o750)).unwrap();
        AgentState::open(home.join(".bigbud/agent/state")).unwrap();
        for created in [".bigbud", ".bigbud/agent", ".bigbud/agent/state"] {
            let mode = fs::metadata(home.join(created))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700, "{created} must not inherit the umask");
        }
        let existing = fs::metadata(&home).unwrap().permissions().mode() & 0o777;
        assert_eq!(existing, 0o750, "an existing ancestor keeps its mode");
        let _ = fs::remove_dir_all(home);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_symlink_state_path() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let target = std::env::temp_dir().join(format!("bigbud-state-target-{suffix}"));
        let link = std::env::temp_dir().join(format!("bigbud-state-link-{suffix}"));
        fs::create_dir_all(&target).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(matches!(
            AgentState::open(&link),
            Err(AgentStateError::Symlink)
        ));
        let _ = fs::remove_file(link);
        let _ = fs::remove_dir_all(target);
    }

    #[test]
    fn rejects_a_clock_before_unix_epoch() {
        assert!(matches!(
            format_epoch_at(UNIX_EPOCH - std::time::Duration::from_secs(1)),
            Err(AgentStateError::ClockBeforeUnixEpoch(_))
        ));
    }
}
