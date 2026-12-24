//! Remote shell integration for agent hooks and for markers alone. The client generates the
//! scripts with a directory placeholder; this host writes them privately and composes the pane
//! environment from its own process environment, mirroring the local `shellIntegrationEnv`.
use bigbud_protocol::v1;
use std::collections::HashMap;
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// Replaced by the private integration directory in every file and derived path.
pub const DIR_PLACEHOLDER: &str = "@BIGBUD_HOOK_DIR@";
const MAX_FILES: usize = 16;
const MAX_FILE_BYTES: usize = 64 * 1024;

/// Hook and marker-only creates may install the same content-addressed directory at once from
/// different sessions; their shared temporary names must not interleave.
static INSTALL: Mutex<()> = Mutex::new(());

fn safe_relative(path: &str) -> Option<PathBuf> {
    let relative = Path::new(path);
    (!path.is_empty()
        && path.len() <= 256
        && relative
            .components()
            .all(|component| matches!(component, Component::Normal(_))))
    .then(|| relative.to_path_buf())
}

/// Writes the files under `<root>/<content hash>/` and returns that directory.
pub fn install(root: &Path, files: &[v1::TerminalAgentHookFile]) -> io::Result<PathBuf> {
    if files.is_empty() || files.len() > MAX_FILES {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut digest = 0xcbf2_9ce4_8422_2325_u64;
    for file in files {
        if file.content.len() > MAX_FILE_BYTES {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        for byte in file
            .relative_path
            .bytes()
            .chain([0])
            .chain(file.content.iter().copied())
        {
            digest = (digest ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    let dir = root.join(format!("si-{digest:016x}"));
    let _serial = INSTALL
        .lock()
        .map_err(|_| io::Error::other("shell integration install lock poisoned"))?;
    let dir_text = dir.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    // The scripts single-quote this path; refuse anything that could escape the quoting.
    if dir_text.contains(['\'', '"', '\\', '\n']) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    for file in files {
        let relative = safe_relative(&file.relative_path).ok_or(io::ErrorKind::InvalidInput)?;
        let target = dir.join(&relative);
        let content = String::from_utf8(file.content.clone())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?
            .replace(DIR_PLACEHOLDER, dir_text);
        if std::fs::read(&target).is_ok_and(|existing| existing == content.as_bytes()) {
            continue;
        }
        let parent = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
        let temporary = target.with_extension(format!("{}.tmp", std::process::id()));
        let mut handle = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(if file.executable { 0o700 } else { 0o600 })
            .open(&temporary)?;
        handle.write_all(content.as_bytes())?;
        handle.sync_all()?;
        std::fs::rename(&temporary, &target)?;
    }
    Ok(dir)
}

/// The marker environment (`shellIntegrationEnv` without agent hooks), layered over `base`
/// (this host's environment plus the request's overrides). Only variables change; shell
/// arguments and user files never do.
pub fn marker_environment(
    dir: &Path,
    base: &HashMap<String, String>,
) -> Option<Vec<(String, String)>> {
    let dir = dir.to_str()?;
    let bootstrap = format!(". '{dir}/bash/bigbud.bash'");
    let fish = format!("{dir}/fish");
    let mut env = vec![
        ("BIGBUD_SHELL_INTEGRATION_DIR".to_owned(), dir.to_owned()),
        ("ZDOTDIR".to_owned(), format!("{dir}/zsh")),
        (
            "PROMPT_COMMAND".to_owned(),
            match base.get("PROMPT_COMMAND").filter(|value| !value.is_empty()) {
                Some(existing) => format!("{bootstrap}\n{existing}"),
                None => bootstrap,
            },
        ),
        ("BIGBUD_FISH_DATA_DIR".to_owned(), fish.clone()),
        (
            "XDG_DATA_DIRS".to_owned(),
            format!(
                "{fish}:{}",
                base.get("XDG_DATA_DIRS")
                    .filter(|value| !value.is_empty())
                    .map_or("/usr/local/share:/usr/share", String::as_str)
            ),
        ),
    ];
    if let Some(zdotdir) = base.get("ZDOTDIR") {
        env.push(("BIGBUD_ZSH_ZDOTDIR".to_owned(), zdotdir.clone()));
    }
    Some(env)
}

/// The agent-hook environment: the markers plus the hook switch and provider hook paths.
pub fn environment(dir: &Path, base: &HashMap<String, String>) -> Option<Vec<(String, String)>> {
    let mut env = marker_environment(dir, base)?;
    let dir = dir.to_str()?;
    env.extend([
        ("BIGBUD_TERMINAL_AGENT_HOOKS".to_owned(), "1".to_owned()),
        (
            "BIGBUD_CLAUDE_HOOKS".to_owned(),
            format!("{dir}/claude-hooks.json"),
        ),
        (
            "BIGBUD_CODEX_NOTIFY".to_owned(),
            format!("[\"sh\", \"{dir}/codex-notify.sh\"]"),
        ),
    ]);
    Some(env)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, content: &str) -> v1::TerminalAgentHookFile {
        v1::TerminalAgentHookFile {
            relative_path: path.to_owned(),
            content: content.as_bytes().to_vec(),
            executable: false,
        }
    }

    #[test]
    fn installs_privately_substitutes_the_directory_and_rejects_escapes() {
        let root = std::env::temp_dir().join(format!("bb-si-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let installed = install(
            &root,
            &[file("bash/bigbud.bash", "src @BIGBUD_HOOK_DIR@/x")],
        );
        assert!(installed.is_ok(), "{installed:?}");
        let dir = installed.unwrap_or_default();
        let text = std::fs::read_to_string(dir.join("bash/bigbud.bash")).unwrap_or_default();
        assert_eq!(text, format!("src {}/x", dir.display()));
        for bad in ["../escape", "/abs", ""] {
            assert!(install(&root, &[file(bad, "x")]).is_err(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn environment_preserves_user_prompt_command_and_zdotdir() {
        let base = HashMap::from([
            ("PROMPT_COMMAND".to_owned(), "mine".to_owned()),
            ("ZDOTDIR".to_owned(), "/home/u/z".to_owned()),
        ]);
        let env: HashMap<_, _> = environment(Path::new("/r/si"), &base)
            .unwrap_or_default()
            .into_iter()
            .collect();
        assert_eq!(
            env.get("PROMPT_COMMAND").map(String::as_str),
            Some(". '/r/si/bash/bigbud.bash'\nmine")
        );
        assert_eq!(
            env.get("BIGBUD_ZSH_ZDOTDIR").map(String::as_str),
            Some("/home/u/z")
        );
        assert_eq!(env.get("ZDOTDIR").map(String::as_str), Some("/r/si/zsh"));
    }

    const MARKER_VARIABLES: [&str; 6] = [
        "BIGBUD_SHELL_INTEGRATION_DIR",
        "ZDOTDIR",
        "PROMPT_COMMAND",
        "BIGBUD_FISH_DATA_DIR",
        "XDG_DATA_DIRS",
        "BIGBUD_ZSH_ZDOTDIR",
    ];
    const HOOK_VARIABLES: [&str; 3] = [
        "BIGBUD_TERMINAL_AGENT_HOOKS",
        "BIGBUD_CLAUDE_HOOKS",
        "BIGBUD_CODEX_NOTIFY",
    ];

    fn names(env: Option<Vec<(String, String)>>) -> Vec<String> {
        let mut names: Vec<_> = env
            .unwrap_or_default()
            .into_iter()
            .map(|(n, _)| n)
            .collect();
        names.sort();
        names
    }

    fn sorted(groups: &[&[&str]]) -> Vec<String> {
        let mut names: Vec<_> = groups.concat().into_iter().map(str::to_owned).collect();
        names.sort();
        names
    }

    #[test]
    fn markers_set_only_marker_variables_and_hooks_add_only_hook_variables() {
        let base = HashMap::from([("ZDOTDIR".to_owned(), "/home/u/z".to_owned())]);
        let dir = Path::new("/r/si");
        assert_eq!(
            names(marker_environment(dir, &base)),
            sorted(&[&MARKER_VARIABLES])
        );
        assert_eq!(
            names(environment(dir, &base)),
            sorted(&[&MARKER_VARIABLES, &HOOK_VARIABLES])
        );
        let hooks: HashMap<_, _> = environment(dir, &base)
            .unwrap_or_default()
            .into_iter()
            .collect();
        assert_eq!(
            hooks.get("BIGBUD_CODEX_NOTIFY").map(String::as_str),
            Some("[\"sh\", \"/r/si/codex-notify.sh\"]")
        );
        assert_eq!(
            hooks.get("XDG_DATA_DIRS").map(String::as_str),
            Some("/r/si/fish:/usr/local/share:/usr/share")
        );
    }

    #[test]
    fn install_keeps_the_executable_bit_and_enforces_file_limits() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("bb-si-limits-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mut script = file("codex-notify.sh", "#!/bin/sh\n");
        script.executable = true;
        let installed = install(&root, &[script, file("zsh/.zshenv", "z")]);
        assert!(installed.is_ok(), "{installed:?}");
        let dir = installed.unwrap_or_default();
        let mode = |path: &str| {
            std::fs::metadata(dir.join(path)).map_or(0, |meta| meta.permissions().mode() & 0o777)
        };
        assert_eq!(mode("codex-notify.sh"), 0o700);
        assert_eq!(mode("zsh/.zshenv"), 0o600);
        let oversized = file("big", &"x".repeat(MAX_FILE_BYTES + 1));
        assert!(install(&root, &[oversized]).is_err());
        assert!(install(&root, &[]).is_err());
        let too_many: Vec<_> = (0..=MAX_FILES)
            .map(|i| file(&format!("f{i}"), "x"))
            .collect();
        assert!(install(&root, &too_many).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
