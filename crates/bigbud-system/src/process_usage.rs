//! One read-only pass over this user's processes, to find who is using given executables.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Scripts run through an interpreter name themselves within the first few arguments.
const SCRIPT_ARGUMENTS: usize = 4;
const INTERPRETERS: [&str; 3] = ["node", "bun", "deno"];
/// Deep enough for any real process tree; bounds a malformed parent cycle.
const MAX_ANCESTORS: usize = 64;

#[derive(Clone, Debug)]
pub struct ProcessUse {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub start_time: u64,
    pub name: String,
    pub executable: Option<PathBuf>,
    pub arguments: Vec<String>,
}

pub struct ProcessTable {
    processes: Vec<ProcessUse>,
    parents: HashMap<u32, u32>,
}

impl ProcessTable {
    /// Reads the current user's processes. Environment data is never requested.
    pub fn read() -> Option<Self> {
        let mut system = System::new();
        let _updated = system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .without_tasks()
                .with_exe(UpdateKind::Always)
                .with_cmd(UpdateKind::Always)
                .with_user(UpdateKind::Always),
        );
        let own = system.process(Pid::from_u32(std::process::id()))?;
        let user = own.user_id()?;
        let mut table = Self {
            processes: Vec::new(),
            parents: HashMap::new(),
        };
        for (pid, process) in system.processes() {
            let pid = pid.as_u32();
            let name = process.name().to_string_lossy().into_owned();
            if let Some(parent) = process.parent() {
                table.parents.insert(pid, parent.as_u32());
            }
            // A process of another user cannot be confirmed as idle, but it cannot be bigbud's
            // own session either, and vendor installs in a home folder are private to that user.
            if process.user_id() != Some(user) {
                continue;
            }
            table.processes.push(ProcessUse {
                pid,
                parent_pid: process.parent().map(|parent| parent.as_u32()),
                start_time: process.start_time(),
                name,
                executable: process.exe().map(live_path),
                arguments: process
                    .cmd()
                    .iter()
                    .map(|argument| argument.to_string_lossy().into_owned())
                    .collect(),
            });
        }
        Some(table)
    }

    /// Processes running from one of `roots`: a file, or any file below a folder.
    pub fn using(&self, roots: &[PathBuf]) -> Vec<&ProcessUse> {
        self.processes
            .iter()
            .filter(|process| {
                process
                    .executable
                    .as_deref()
                    .is_some_and(|path| below(path, roots))
                    || process
                        .arguments
                        .iter()
                        .take(SCRIPT_ARGUMENTS)
                        .any(|argument| {
                            let path = Path::new(argument);
                            path.is_absolute() && below(path, roots)
                        })
            })
            .collect()
    }

    /// Processes started as `name` whose program file can no longer be found, which is how a
    /// running program looks after its file was replaced.
    pub fn replaced(&self, name: &str) -> Vec<&ProcessUse> {
        self.processes
            .iter()
            .filter(|process| {
                process.executable.is_none()
                    && process
                        .arguments
                        .first()
                        .is_some_and(|title| Path::new(title).ends_with(name))
            })
            .collect()
    }

    /// Whether a process goes by one of these names but hides which file it runs, for example
    /// a Node program that replaced its own title and with it the script path.
    pub fn unresolved(&self, names: &[&str]) -> bool {
        self.processes.iter().any(|process| {
            let title = process
                .arguments
                .first()
                .and_then(|title| title.split_ascii_whitespace().next())
                .and_then(|title| Path::new(title).file_name()?.to_str());
            match process.executable.as_deref().and_then(Path::file_name) {
                None => {
                    names.contains(&process.name.as_str())
                        || title.is_some_and(|title| names.contains(&title))
                }
                Some(program) => {
                    INTERPRETERS.iter().any(|known| program == *known)
                        && title.is_some_and(|title| names.contains(&title))
                }
            }
        })
    }

    pub fn is_descendant(&self, pid: u32, ancestor: u32) -> bool {
        let mut current = pid;
        for _ in 0..MAX_ANCESTORS {
            match self.parents.get(&current) {
                Some(parent) if *parent == ancestor => return true,
                Some(parent) if *parent != current => current = *parent,
                _ => return false,
            }
        }
        false
    }
}

/// Start time of one live process. A pid alone may have been reused.
pub fn start_time(pid: u32) -> Option<u64> {
    if pid == 0 {
        return None;
    }
    let target = Pid::from_u32(pid);
    let mut system = System::new();
    let _updated = system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target]),
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    let process = system.process(target)?;
    (!matches!(
        process.status(),
        sysinfo::ProcessStatus::Zombie | sysinfo::ProcessStatus::Dead
    ))
    .then(|| process.start_time())
}

/// Linux reports a replaced executable as "<path> (deleted)".
fn live_path(path: &Path) -> PathBuf {
    path.to_str()
        .and_then(|text| text.strip_suffix(" (deleted)"))
        .map_or_else(|| path.to_path_buf(), PathBuf::from)
}

fn below(path: &Path, roots: &[PathBuf]) -> bool {
    if roots.iter().any(|root| path.starts_with(root)) {
        return true;
    }
    path.canonicalize()
        .is_ok_and(|real| roots.iter().any(|root| real.starts_with(root)))
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use super::*;

    #[test]
    fn a_deleted_executable_keeps_its_original_path() {
        assert_eq!(
            live_path(Path::new("/home/a/omp (deleted)")),
            PathBuf::from("/home/a/omp")
        );
    }
}
