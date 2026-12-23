use super::*;
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::process::Command;

#[test]
fn recipe_shell_parses_only_fixed_command_and_bound_operands() {
    let binary = "/guest/agent's $(exit 99); *";
    let state = "/guest/state's $HOME; *";
    let hash = "a1".repeat(32);
    let recipe = Recipe::new(Path::new(binary), &hash, Path::new(state)).expect("binding");
    let command = recipe.command().strip_prefix("exec ").expect("fixed exec");
    // Exercise the same shell quoting without executing the recipe or a proxy.
    let output = Command::new("/bin/sh")
        .args(["-c", &format!("set -- {command}; printf '%s\\0' \"$@\"")])
        .output()
        .expect("shell parse");
    assert!(output.status.success());
    assert_eq!(
        output
            .stdout
            .strip_suffix(b"\0")
            .expect("terminator")
            .split(|b| *b == 0)
            .collect::<Vec<_>>(),
        [
            "/usr/bin/env",
            "-i",
            "LC_ALL=C",
            "/bin/bash",
            "-o",
            "pipefail",
            "-c",
            SCRIPT,
            "bigbud-agent-proxy",
            binary,
            &hash,
            state,
            &MAX_BINARY_BYTES.to_string(),
        ]
        .map(str::as_bytes),
    );
    assert_eq!(
        SCRIPT.lines().last(),
        Some("BIGBUD_AGENT_STATE_DIR=$state exec \"$fd\" --proxy"),
    );
    assert!(!SCRIPT.contains("--ephemeral"));
    assert!(!SCRIPT.contains("--supervisor"));
    assert!(
        Command::new("/bin/bash")
            .env_clear()
            .args(["-n", "-c", SCRIPT])
            .status()
            .expect("check Bash syntax")
            .success()
    );
}

#[test]
fn scoped_recipe_binds_only_the_managed_binary_and_exact_registry() {
    use crate::v1::{AgentRuntime, AgentRuntimeOrigin};
    let root = "/home/test/.bigbud/agent";
    let state = format!("{root}/runtimes/g-2");
    let hash = "ab".repeat(32);
    let registry = "cc".repeat(32);
    let mut runtime = AgentRuntime {
        origin: AgentRuntimeOrigin::Managed.into(),
        generation: "g-2".into(),
        version: "1.2.3".into(),
        sha256: hash.clone(),
        binary_path: format!("{root}/bin/1.2.3/{hash}/bigbud-remote-agent"),
        socket_path: format!("{state}/supervisor.sock"),
        log_path: format!("{state}/supervisor.log"),
        state_path: state,
        ..Default::default()
    };
    let recipe = Recipe::scoped(&runtime, &registry).expect("managed");
    assert!(recipe.command().contains(&registry));
    assert!(SCOPED_SCRIPT.contains("/proc/self/fd/9"));
    assert!(SCOPED_SCRIPT.contains("$approved_registry"));
    assert!(SCOPED_SCRIPT.contains("${digest%% *} == \"$expected\""));
    assert_eq!(
        SCOPED_SCRIPT.lines().last(),
        Some("BIGBUD_SCOPED_PUBLICATION_DIR=$receipt_dir exec \"$fd\" --scoped-workspace")
    );
    assert!(!SCOPED_SCRIPT.contains("--proxy"));
    assert!(!SCRIPT.contains("--scoped-workspace"));
    assert!(
        Command::new("/bin/bash")
            .env_clear()
            .args(["-n", "-c", SCOPED_SCRIPT])
            .status()
            .expect("check Bash syntax")
            .success()
    );
    assert!(Recipe::scoped(&runtime, "invalid").is_err());
    runtime.origin = AgentRuntimeOrigin::LegacyExternal.into();
    assert!(Recipe::scoped(&runtime, &registry).is_err());
    runtime.origin = AgentRuntimeOrigin::Managed.into();
    runtime.binary_path = "/tmp/unapproved".into();
    assert!(Recipe::scoped(&runtime, &registry).is_err());
}

#[test]
fn terminal_recipe_uses_only_the_verified_account_endpoint() {
    use crate::v1::{AgentRuntime, AgentRuntimeOrigin};
    let root = "/home/test/.bigbud/agent";
    let state = format!("{root}/runtimes/g-2");
    let hash = "ab".repeat(32);
    let mut runtime = AgentRuntime {
        origin: AgentRuntimeOrigin::Managed.into(),
        generation: "g-2".into(),
        version: "1.2.3".into(),
        build_digest: "build:example".into(),
        target_triple: "aarch64-unknown-linux-musl".into(),
        sha256: hash.clone(),
        binary_path: format!("{root}/bin/1.2.3/{hash}/bigbud-remote-agent"),
        socket_path: format!("{state}/supervisor.sock"),
        log_path: format!("{state}/supervisor.log"),
        state_path: state,
    };
    let recipe = Recipe::terminal_helper(&runtime, false).expect("managed terminal helper");
    assert!(recipe.command().contains("'/home/test/.bigbud-terminal'"));
    assert!(!recipe.command().contains(&runtime.state_path));
    assert!(
        recipe
            .command()
            .ends_with(r#""${HOME:?}" '1.2.3' 'build:example' aarch64"#)
    );
    assert!(TERMINAL_SCRIPT.contains("! -L $socket && -S $socket"));
    assert!(TERMINAL_SCRIPT.contains("${digest%% *} == \"$expected\""));
    assert!(TERMINAL_SCRIPT.contains(r#""$fd" --check --capabilities </dev/null"#));
    assert!(TERMINAL_SCRIPT.ends_with("exec \"$fd\" --terminal-proxy\n"));
    for forbidden in [
        "BIGBUD_AGENT_STATE_DIR",
        "--terminal-server",
        "--supervisor",
        "--proxy",
        "--scoped-workspace",
    ] {
        assert!(!TERMINAL_SCRIPT.contains(forbidden));
    }
    assert!(
        Command::new("/bin/bash")
            .env_clear()
            .args(["-n", "-c", TERMINAL_SCRIPT])
            .status()
            .unwrap()
            .success()
    );
    let startup = Recipe::terminal_helper(&runtime, true).unwrap();
    assert!(startup.command().contains(&quote(TERMINAL_START_SCRIPT)));
    assert!(
        Command::new("/bin/bash")
            .env_clear()
            .args(["-n", "-c", TERMINAL_START_SCRIPT])
            .status()
            .unwrap()
            .success()
    );
    let (before, after) = TERMINAL_START_SCRIPT
        .split_once("--terminal-server")
        .unwrap();
    assert!(before.contains("terminal-helper=1"));
    assert!(before.contains("os.setsid()"));
    assert!(before.contains("os.dup2(null, target)"));
    assert!(before.contains("os.set_inheritable(9, False)"));
    assert!(before.contains("os.execve(9,"));
    assert!(
        before.contains("export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
    );
    assert!(before.contains(r#"export HOME="$home""#));
    assert!(after.contains("attempt<60"));
    assert!(after.ends_with("verify_route || exit 126\nexec \"$fd\" --terminal-proxy\n"));
    runtime.target_triple = "x86_64-pc-windows-msvc".into();
    assert!(Recipe::terminal_helper(&runtime, false).is_err());
    runtime.target_triple = "x86_64-unknown-linux-gnu".into();
    runtime.origin = AgentRuntimeOrigin::LegacyExternal.into();
    assert!(Recipe::terminal_helper(&runtime, false).is_err());
    runtime.origin = AgentRuntimeOrigin::Managed.into();
    runtime.generation = "g-3".into();
    assert!(Recipe::terminal_helper(&runtime, false).is_err());
    runtime.generation = "g-2".into();
    runtime.binary_path = "/tmp/unapproved".into();
    assert!(Recipe::terminal_helper(&runtime, false).is_err());
}

#[test]
fn terminal_identity_rejects_old_binaries_or_drift_before_proxy_exec() {
    // Exercise the recipe's exact identity check, without executing any remote binary.
    let (_, check) = TERMINAL_SCRIPT
        .split_once("</dev/null) || exit 126\n")
        .unwrap();
    let check = check
        .strip_suffix("exec \"$fd\" --terminal-proxy\n")
        .unwrap();
    let script = format!("identity=$1\n{check}");
    let base = "bigbud-remote-agent\t1.2.3\t1\t12\tbuild:abc\tlinux\tx86_64\tinspect-local=1";
    let good = format!("{base}\tterminal-helper=1\tother=1");
    let probe = |line: &str| {
        Command::new("/bin/bash")
            .env_clear()
            .args([
                "-c",
                &script,
                "fixture",
                line,
                "",
                "",
                "",
                "",
                "1.2.3",
                "build:abc",
                "x86_64",
            ])
            .status()
            .unwrap()
            .code()
    };
    assert_eq!(probe(&good), Some(0));
    for bad in [
        base.to_owned(),
        good.replace("helper=1", "helper=10"),
        good.replace("1.2.3", "1.2.4"),
        good.replace("abc", "xyz"),
        good.replace("linux", "macos"),
        good.replace("x86_64", "aarch64"),
        format!("{good}\n{good}"),
    ] {
        assert_eq!(probe(&bad), Some(126));
    }
}

#[test]
fn rejects_nonexact_paths_and_invalid_digests() {
    let binary = Path::new("/guest/install/agent");
    let state = Path::new("/guest/state");
    let hash = "a".repeat(64);
    for path in [
        Path::new(""),
        Path::new("/"),
        Path::new("relative/agent"),
        Path::new("//guest/agent"),
        Path::new("/guest//agent"),
        Path::new("/guest/./agent"),
        Path::new("/guest/../agent"),
        Path::new("/guest/agent/"),
        Path::new("/guest/agent\n"),
        Path::new("/guest/state\0"),
        Path::new(OsStr::from_bytes(b"/guest/\xff")),
    ] {
        assert!(Recipe::new(path, &hash, state).is_err(), "{path:?}");
        assert!(Recipe::new(binary, &hash, path).is_err(), "{path:?}");
    }
    for invalid in ["a".repeat(63), "A".repeat(64), "'".repeat(64)] {
        assert!(Recipe::new(binary, &invalid, state).is_err());
    }
}

#[test]
fn bounds_binary_and_supervisor_socket_paths_by_byte_length() {
    let binary = Path::new("/guest/install/agent");
    let hash = "a".repeat(64);
    let state_at_limit = format!("/{}", "é".repeat((MAX_STATE_BYTES - 1) / 2));
    assert_eq!(state_at_limit.len(), MAX_STATE_BYTES);
    assert!(Recipe::new(binary, &hash, Path::new(&state_at_limit)).is_ok());
    assert!(Recipe::new(binary, &hash, Path::new(&(state_at_limit + "x"))).is_err());
    let oversized = format!("/{}", "a".repeat(MAX_PATH_BYTES));
    assert!(Recipe::new(Path::new(&oversized), &hash, Path::new("/guest/state")).is_err());
}

#[test]
fn only_explicit_start_allows_missing_state_and_never_follows_links() {
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("owner-terminal-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let state = root.join(".bigbud-terminal");
    let probe = |start: &str| {
        let script = format!(
            "{}\nprivate_dir() {{ [[ ! -L $1 && -d $1 ]]; }}\nstart=$1 state=$2 account_home=$3\nverify_route",
            include_str!("terminal_route.sh")
        );
        Command::new("/bin/bash")
            .env_clear()
            .args(["-c", &script, "fixture", start])
            .arg(&state)
            .arg(&root)
            .status()
            .unwrap()
            .success()
    };
    assert!(!probe("0"));
    assert!(probe("1"));
    std::os::unix::fs::symlink(root.join("missing"), &state).unwrap();
    assert!(!probe("1"));
    std::fs::remove_file(&state).unwrap();
    std::fs::create_dir(&state).unwrap();
    assert!(!probe("0"));
    assert!(probe("1"));
    std::os::unix::fs::symlink(root.join("missing"), state.join("terminal.sock")).unwrap();
    assert!(!probe("1"));
    std::fs::remove_dir_all(root).unwrap();
}
