//! Shell integration on PTY create: agent hooks or markers alone (terminal command suggestions
//! plan, Phase 6b). Unix only, never for a local launch, and `agent_hooks` wins over both.
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::*;

const HOOK_ONLY: [&str; 6] = [
    "BIGBUD_TERMINAL_AGENT_HOOKS",
    "BIGBUD_CLAUDE_HOOKS",
    "BIGBUD_CODEX_NOTIFY",
    "BIGBUD_TERMINAL_LAUNCH_SOCKET",
    "BIGBUD_TERMINAL_LAUNCH_TOKEN",
    "BIGBUD_TERMINAL_LAUNCHER_BINARY",
];

fn files(marker: &str) -> Vec<v1::TerminalAgentHookFile> {
    vec![v1::TerminalAgentHookFile {
        relative_path: "bash/bigbud.bash".to_owned(),
        content: format!("# {marker} @BIGBUD_HOOK_DIR@").into_bytes(),
        executable: false,
    }]
}

fn hooks() -> Option<v1::TerminalAgentHooks> {
    Some(v1::TerminalAgentHooks {
        files: files("hooks"),
    })
}

fn markers() -> Option<v1::TerminalShellIntegration> {
    Some(v1::TerminalShellIntegration {
        files: files("markers"),
    })
}

#[test]
fn hooks_win_and_local_launches_take_no_integration() {
    let request = |agent_hooks, shell_integration, local_launch| v1::PtyCreateRequest {
        agent_hooks,
        shell_integration,
        local_launch,
        ..Default::default()
    };
    let none = request(None, None, false);
    assert!(pane_integration(&none).is_none());
    let markers_only = request(None, markers(), false);
    assert!(matches!(
        pane_integration(&markers_only),
        Some(PaneIntegration::Markers(_))
    ));
    let hooks_only = request(hooks(), None, false);
    assert!(matches!(
        pane_integration(&hooks_only),
        Some(PaneIntegration::Hooks(_))
    ));
    let both = request(hooks(), markers(), false);
    assert!(matches!(
        pane_integration(&both),
        Some(PaneIntegration::Hooks(_))
    ));
    for local in [
        request(None, markers(), true),
        request(hooks(), None, true),
        request(hooks(), markers(), true),
    ] {
        assert!(pane_integration(&local).is_none());
    }
}

struct Fixture {
    session: AgentSession,
    root: PathBuf,
}

impl Fixture {
    #[expect(clippy::expect_used, reason = "test fixture setup must succeed")]
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "bigbud-session-pty-integration-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).expect("create isolated PTY fixture directory");
        let mut session = AgentSession::with_epoch("pty-integration");
        session
            .handle(test_helpers::hello())
            .expect("complete hello");
        session
            .handle(v1::Frame {
                payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                    v1::WorkspaceOpenRequest {
                        request_id: "open".to_owned(),
                        workspace_handle: "workspace".to_owned(),
                        root: root.to_string_lossy().into_owned(),
                    },
                )),
            })
            .expect("open fixture workspace");
        Self { session, root }
    }

    /// Runs the create up to native dispatch and returns the environment it would launch with.
    #[expect(clippy::expect_used, reason = "the create must reach native dispatch")]
    fn launch_environment(&mut self, request: v1::PtyCreateRequest) -> HashMap<String, String> {
        let mut seen = None;
        let result = self
            .session
            .prepare_pty_create_with(request, |_, _, environment| {
                seen = Some(environment.to_vec());
                Err(pty::PtyError::Unsupported)
            });
        assert!(matches!(result, Err(SessionError::Pty(_))));
        seen.expect("create reached native dispatch")
            .into_iter()
            .collect()
    }

    fn request(&self, id: &str) -> v1::PtyCreateRequest {
        v1::PtyCreateRequest {
            request_id: format!("create-{id}"),
            pty_id: id.to_owned(),
            request_digest: vec![1],
            workspace_handle: "workspace".to_owned(),
            shell: "/bin/sh".to_owned(),
            cols: 80,
            rows: 24,
            ..Default::default()
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        assert!(fs::remove_dir_all(&self.root).is_ok());
    }
}

#[test]
fn a_shell_integration_create_installs_files_and_sets_only_marker_variables() {
    let mut fixture = Fixture::new();
    let request = v1::PtyCreateRequest {
        shell_integration: markers(),
        ..fixture.request("markers")
    };
    let env = fixture.launch_environment(request);
    let dir = PathBuf::from(&env["BIGBUD_SHELL_INTEGRATION_DIR"]);
    assert_eq!(
        fs::read_to_string(dir.join("bash/bigbud.bash")).unwrap(),
        format!("# markers {}", dir.display())
    );
    for name in [
        "ZDOTDIR",
        "PROMPT_COMMAND",
        "BIGBUD_FISH_DATA_DIR",
        "XDG_DATA_DIRS",
    ] {
        assert!(env.contains_key(name), "{name}");
    }
    for name in HOOK_ONLY {
        assert!(!env.contains_key(name), "{name}");
    }
}

#[test]
fn agent_hooks_win_when_both_fields_arrive() {
    let _serial = crate::terminal_hook_remote::SINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let mut fixture = Fixture::new();
    let request = v1::PtyCreateRequest {
        agent_hooks: hooks(),
        shell_integration: markers(),
        ..fixture.request("both")
    };
    let env = fixture.launch_environment(request);
    for name in HOOK_ONLY {
        assert!(env.contains_key(name), "{name}");
    }
    let dir = PathBuf::from(&env["BIGBUD_SHELL_INTEGRATION_DIR"]);
    assert_eq!(
        fs::read_to_string(dir.join("bash/bigbud.bash")).unwrap(),
        format!("# hooks {}", dir.display())
    );
    // The failed dispatch released the hook pane, so nothing is left to inhibit an upgrade.
    assert!(!crate::terminal_hook_remote::active());
}
