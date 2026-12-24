//! Where this worker may look and what it may pass on. Built once at startup.

use crate::protocol::ToolId;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Everything an installer may inherit. Overrides such as `PI_SELF_UPDATE_COMMAND`,
/// `MUSE_CHANNEL` and every `BIGBUD_*` value are dropped by not being listed.
const INHERITED: [&str; 38] = [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LANGUAGE",
    "LC_ALL",
    "LC_CTYPE",
    "LC_MESSAGES",
    "TZ",
    "TMPDIR",
    "TEMP",
    "TMP",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "CURL_CA_BUNDLE",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "USERPROFILE",
    "USERNAME",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "SystemRoot",
    "SystemDrive",
    "ComSpec",
    "PATHEXT",
    "HOMEDRIVE",
    "HOMEPATH",
];
/// Where package managers keep their global installs. Only a user's own command gets these.
const TOOL_HOMES: [&str; 12] = [
    "PNPM_HOME",
    "BUN_INSTALL",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOBIN",
    "NVM_DIR",
    "VOLTA_HOME",
    "PYENV_ROOT",
    "PIPX_HOME",
    "PIPX_BIN_DIR",
    "UV_TOOL_BIN_DIR",
];
const SYSTEM_PATH: [&str; 4] = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const HOMEBREW_PREFIXES: [&str; 3] = ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"];

/// Read-only children may be stopped. Nothing here applies to an installer.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    pub identify: Duration,
    pub offer: Duration,
    pub preview: Duration,
    pub verify: Duration,
    pub service: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            identify: Duration::from_secs(4),
            offer: Duration::from_millis(7_500),
            preview: Duration::from_secs(120),
            // The first start of a new large binary is slow while the system scans it.
            verify: Duration::from_secs(30),
            service: Duration::from_secs(20),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Context {
    pub(crate) home: Option<PathBuf>,
    pub(crate) env: BTreeMap<String, String>,
    pub(crate) tool_homes: Vec<(&'static str, String)>,
    pub(crate) prefixes: Vec<PathBuf>,
    pub(crate) qualify: Option<ToolId>,
    pub(crate) limits: Limits,
}

impl Context {
    /// Reads this process's environment. `qualify` opens one unproven route, and only in a
    /// disposable home folder, so a real installation can never be updated by a test run.
    pub fn from_process(qualify: Option<ToolId>) -> Result<Self, &'static str> {
        let mut env: BTreeMap<String, String> = INHERITED
            .iter()
            .filter_map(|name| Some((name.to_string(), std::env::var(name).ok()?)))
            .filter(|(_, value)| !value.is_empty())
            .collect();
        env.insert(
            "PATH".to_owned(),
            search_path(std::env::var("PATH").ok().as_deref()),
        );
        let home = env
            .get("HOME")
            .or_else(|| env.get("USERPROFILE"))
            .map(PathBuf::from)
            .filter(|path| path.is_absolute());
        let mut prefixes: Vec<PathBuf> = HOMEBREW_PREFIXES.iter().map(PathBuf::from).collect();
        if qualify.is_some() {
            let disposable = home
                .as_deref()
                .and_then(|path| path.canonicalize().ok())
                .ok_or("--qualify needs a disposable HOME")?;
            let real = account_home().and_then(|path| path.canonicalize().ok());
            if real.is_none_or(|real| real == disposable) {
                return Err("--qualify refuses the account's real home folder");
            }
            prefixes = vec![disposable.join("homebrew"), disposable.join(".linuxbrew")];
        }
        let tool_homes = tool_homes(&env);
        Ok(Self {
            home,
            env,
            tool_homes,
            prefixes,
            qualify,
            limits: Limits::default(),
        })
    }

    pub(crate) fn search(&self) -> impl Iterator<Item = PathBuf> + '_ {
        self.env
            .get("PATH")
            .into_iter()
            .flat_map(|path| std::env::split_paths(path))
            .filter(|path| path.is_absolute())
    }

    /// The first program of this name on PATH, as a shell would choose it.
    pub(crate) fn find(&self, name: &str) -> Option<PathBuf> {
        self.search()
            .map(|folder| folder.join(name))
            .find(|path| path.is_file())
    }

    pub(crate) fn in_home(&self, relative: &str) -> Option<PathBuf> {
        Some(self.home.as_deref()?.join(relative))
    }

    /// A qualification run may touch only files inside its disposable home.
    pub(crate) fn qualifies(&self, tool: ToolId, target: &Path) -> bool {
        self.qualify == Some(tool)
            && self
                .home
                .as_deref()
                .and_then(|home| home.canonicalize().ok())
                .is_some_and(|home| target.starts_with(home))
    }
}

fn tool_homes(env: &BTreeMap<String, String>) -> Vec<(&'static str, String)> {
    let mut homes: Vec<_> = TOOL_HOMES
        .into_iter()
        .filter_map(|name| Some((name, std::env::var(name).ok()?)))
        .filter(|(_, value)| !value.is_empty())
        .collect();
    // An app opened from the desktop has the login shell's PATH only, and pnpm needs its home.
    if !homes.iter().any(|(name, _)| *name == "PNPM_HOME")
        && let Some(home) = pnpm_home(env.get("PATH").map_or("", String::as_str))
    {
        homes.push(("PNPM_HOME", home));
    }
    homes
}

/// pnpm puts its home, or the `bin` folder in it, on PATH.
fn pnpm_home(path: &str) -> Option<String> {
    std::env::split_paths(path).find_map(|folder| {
        let home = if folder.ends_with("pnpm/bin") {
            folder.parent()?.to_path_buf()
        } else {
            folder
        };
        home.ends_with("pnpm")
            .then(|| home.to_string_lossy().into_owned())
    })
}

fn search_path(inherited: Option<&str>) -> String {
    let mut folders: Vec<PathBuf> = inherited
        .into_iter()
        .flat_map(|path| std::env::split_paths(path))
        .collect();
    if cfg!(unix) {
        for folder in SYSTEM_PATH.map(PathBuf::from) {
            if !folders.contains(&folder) {
                folders.push(folder);
            }
        }
    }
    std::env::join_paths(folders)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| SYSTEM_PATH.join(":"))
}

/// The home folder recorded for this account, whatever HOME says.
fn account_home() -> Option<PathBuf> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut buffer = vec![0; 16 * 1024];
        // SAFETY: passwd is a plain C struct for which all-zero bytes are a valid value.
        let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
        let mut found = std::ptr::null_mut();
        // SAFETY: every pointer refers to a live local, and the length matches `buffer`.
        let status = unsafe {
            libc::getpwuid_r(
                libc::getuid(),
                &mut entry,
                buffer.as_mut_ptr(),
                buffer.len(),
                &mut found,
            )
        };
        if status != 0 || found.is_null() || entry.pw_dir.is_null() {
            return None;
        }
        // SAFETY: on success pw_dir points to a NUL-terminated string inside `buffer`.
        let home = unsafe { std::ffi::CStr::from_ptr(entry.pw_dir) };
        Some(PathBuf::from(std::ffi::OsStr::from_bytes(home.to_bytes())))
    }
    #[cfg(not(unix))]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
}

#[cfg(test)]
#[path = "context.fixture.rs"]
pub(crate) mod fixture;
