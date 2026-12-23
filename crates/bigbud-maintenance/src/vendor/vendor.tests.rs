use crate::context::fixture::Sandbox;
use crate::packages::fixture::release;
use crate::protocol::{InstallerKind, OfferStatus, ToolId, UpdateStyle};
use crate::route;
use std::fs;
use std::os::unix::fs::PermissionsExt;

const BIN: &str = "home/.local/bin";

fn claude(sandbox: &Sandbox) {
    let program = sandbox.script(
        "home/.local/share/claude/versions/2.1.0",
        "echo '2.1.0 (Claude Code)'",
    );
    sandbox.link(program, &format!("{BIN}/claude"));
}

fn muse(sandbox: &Sandbox) {
    sandbox.script(
        &format!("{BIN}/muse"),
        "# MUSE_LAUNCHER_INSTALL https://api.meta.ai/muse-code/channels/$channel",
    );
    sandbox.write(&format!("{BIN}/.muse-version"), "1.5.1-R11278.1\n");
    sandbox.write(
        &format!("{BIN}/.muse-release-info.json"),
        r#"{"channel":"muse-stable","version":"1.5.1-R11278.1"}"#,
    );
    sandbox.write(&format!("{BIN}/muse-bin-1.5.1-R11278.1"), "program");
}

fn pi(sandbox: &Sandbox) {
    let agent = "home/.pi/agent";
    let launcher = sandbox.script(&format!("{agent}/bin/pi"), "echo 1.10.0");
    sandbox.link(launcher, &format!("{BIN}/pi"));
    sandbox.write(&format!("{agent}/install/current-version"), "1.10.0\n");
    sandbox.write(
        &format!("{agent}/install/managed-install.json"),
        r#"{"kind":"pi-managed-install","schemaVersion":1,"layout":"releases-v1"}"#,
    );
    sandbox.write(
        &format!("{agent}/install/releases/1.10.0/package.json"),
        "{}",
    );
}

fn reason(sandbox: &Sandbox, tool: ToolId, launcher: &str) -> Option<String> {
    route::identify(&sandbox.context, &sandbox.input(tool, launcher)).reason_code
}

#[test]
fn recognizes_each_vendor_layout_and_its_exact_command() {
    let sandbox = Sandbox::new();
    claude(&sandbox);
    muse(&sandbox);
    pi(&sandbox);
    let devin = sandbox.script(
        "home/.local/share/devin/cli/_versions/3.0.0/bin/devin",
        "echo devin 3.0.0",
    );
    sandbox.link("3.0.0", "home/.local/share/devin/cli/_versions/current");
    assert!(devin.is_file());
    sandbox.link(
        sandbox
            .root
            .join("home/.local/share/devin/cli/_versions/current/bin/devin"),
        &format!("{BIN}/devin"),
    );
    sandbox.script(&format!("{BIN}/agy"), "echo 1.6.1");
    sandbox.script(
        &format!("{BIN}/copilot"),
        "echo 'GitHub Copilot CLI 1.0.69.'",
    );
    sandbox.script("home/.opencode/bin/opencode", "echo opencode v2.6.6");
    let side = UpdateStyle::SideBySide;
    let place = UpdateStyle::InPlace;
    for (tool, launcher, version, style, args) in [
        (ToolId::ClaudeCode, "claude", "2.1.0", side, "update"),
        (ToolId::Devin, "devin", "3.0.0", side, "update"),
        (ToolId::Pi, "pi", "1.10.0", side, "update self"),
        (ToolId::MuseCode, "muse", "1.5.1-R11278.1", place, "MUSE"),
        (ToolId::Antigravity, "agy", "1.6.1", place, "update"),
        (ToolId::Copilot, "copilot", "1.0.69", place, "update"),
        (
            ToolId::OpenCode,
            "../../.opencode/bin/opencode",
            "2.6.6",
            place,
            "upgrade <version> --method curl",
        ),
    ] {
        let mut input = sandbox.input(tool, &format!("{BIN}/{launcher}"));
        if tool == ToolId::OpenCode {
            input = sandbox.input(tool, "home/.opencode/bin/opencode");
        }
        let found = route::identify(&sandbox.context, &input);
        if matches!(tool, ToolId::MuseCode | ToolId::OpenCode) {
            assert_eq!(found.reason_code.as_deref(), Some("not_yet_proven"));
        }
        assert!(!found.auto_install_enabled, "{tool:?}");
        if tool == ToolId::MuseCode {
            assert_eq!(found.command[..2], ["env", "MUSE_LAUNCHER_INSTALL=1"]);
        } else {
            assert_eq!(found.command[1..].join(" "), args);
        }
        assert!(
            found
                .release_url
                .is_some_and(|url| url.starts_with("https://"))
        );
        let proof = found.proof.expect("proof");
        assert_eq!(proof.installer, InstallerKind::Native);
        assert_eq!(proof.observed_version.as_deref(), Some(version));
        assert_eq!(proof.update_style, Some(style));
    }
}

#[test]
fn a_layout_that_does_not_match_is_an_unknown_installer() {
    let sandbox = Sandbox::new();
    muse(&sandbox);
    pi(&sandbox);
    sandbox.script(&format!("{BIN}/claude"), "echo 2.1.0");
    let unknown = Some("unknown_installer".to_owned());
    assert_eq!(
        reason(&sandbox, ToolId::ClaudeCode, &format!("{BIN}/claude")),
        unknown
    );
    sandbox.write("home/.pi/agent/install/managed-install.json", "{}");
    assert_eq!(reason(&sandbox, ToolId::Pi, &format!("{BIN}/pi")), unknown);
    fs::remove_file(sandbox.root.join(format!("{BIN}/muse-bin-1.5.1-R11278.1"))).expect("remove");
    assert_eq!(
        reason(&sandbox, ToolId::MuseCode, &format!("{BIN}/muse")),
        unknown
    );
}

#[test]
fn cursor_has_no_provable_version_source() {
    let sandbox = Sandbox::new();
    let program = sandbox.script(
        "home/.local/share/cursor-agent/versions/2026.11.22-e9042b2/cursor-agent",
        "exit 0",
    );
    sandbox.link(program, &format!("{BIN}/cursor-agent"));
    let input = sandbox.input(ToolId::Cursor, &format!("{BIN}/cursor-agent"));
    let found = route::identify(&sandbox.context, &input);
    assert_eq!(found.reason_code.as_deref(), Some("no_version_source"));
    assert!(!found.command.iter().any(|word| word == "--channel"));
    let offered = route::offer(&sandbox.context, &found.proof.expect("proof"), Some("{}"));
    assert_eq!(offered.reason_code.as_deref(), Some("no_version_source"));
}

/// The layout Grok's installer leaves: `~/.local/bin/<name>` → `~/.grok/bin/<name>` →
/// `~/.grok/bin/agent-host` → `../downloads/agent-host-<version>-<platform>`.
fn grok(sandbox: &Sandbox, launcher: &str) {
    sandbox.script(
        "home/.grok/downloads/agent-host-2.0.25-macos-aarch64",
        "echo 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]'",
    );
    sandbox.link(
        "../downloads/agent-host-2.0.25-macos-aarch64",
        "home/.grok/bin/agent-host",
    );
    sandbox.link("agent-host", &format!("home/.grok/bin/{launcher}"));
    let bin = sandbox.root.join(format!("home/.grok/bin/{launcher}"));
    sandbox.link(bin, &format!("{BIN}/{launcher}"));
}

#[test]
fn grok_build_follows_the_stable_feed_for_each_launcher_name() {
    for launcher in ["agent", "grok", "cursor-agent"] {
        let sandbox = Sandbox::new();
        grok(&sandbox, launcher);
        let found = route::identify(
            &sandbox.context,
            &sandbox.input(ToolId::Cursor, &format!("{BIN}/{launcher}")),
        );
        // Cursor's native route waits for a qualification run before bigbud updates it.
        assert_eq!(
            found.reason_code.as_deref(),
            Some("not_yet_proven"),
            "{launcher}"
        );
        assert_eq!(
            found.release_url.as_deref(),
            Some("https://x.ai/cli/unified/latest")
        );
        let proof = found.proof.expect("proof");
        assert_eq!(proof.observed_version.as_deref(), Some("2.0.25"));
        assert_eq!(proof.update_style, Some(UpdateStyle::SideBySide));
    }
}

#[test]
fn grok_build_alpha_feed_is_not_followed() {
    let sandbox = Sandbox::new();
    grok(&sandbox, "grok");
    sandbox.write(
        "home/.grok/config.toml",
        "[cli]\nchannel = \"unified-alpha\"\ninstaller = \"internal\"\n\n[cli.channels.unified-alpha]\nbinary = \"agent-host\"\n",
    );
    assert_eq!(
        reason(&sandbox, ToolId::Cursor, &format!("{BIN}/grok")).as_deref(),
        Some("custom_channel")
    );
}

#[test]
fn grok_build_reads_only_the_selected_channel() {
    use super::folders::grok_channel;
    let stable =
        "[cli]\nchannel = \"unified\" # default\n\n[cli.channels.unified-alpha]\nbinary = \"x\"\n";
    assert_eq!(grok_channel(stable), Some("unified"));
    assert_eq!(
        grok_channel("[cli.channels.unified-alpha]\nchannel = \"x\"\n"),
        None
    );
    assert_eq!(
        grok_channel("[cli]\nchannel = 'unified-alpha'\n"),
        Some("unified-alpha")
    );
    assert_eq!(grok_channel(""), None);
}

#[test]
fn grok_build_file_names_give_the_version() {
    use super::folders::grok_version;
    assert_eq!(
        grok_version("agent-host-2.0.25-macos-aarch64"),
        Some("2.0.25")
    );
    assert_eq!(grok_version("agent-host-2.1.0-linux-x86_64"), Some("2.1.0"));
    assert_eq!(
        grok_version("agent-host-2.1.0-windows-x86_64.exe"),
        Some("2.1.0")
    );
    assert_eq!(grok_version("agent-host-2.1.0"), None);
    assert_eq!(grok_version("cursor-agent"), None);
}

#[test]
fn claude_follows_the_users_channel_and_update_switch() {
    let sandbox = Sandbox::new();
    claude(&sandbox);
    let launcher = format!("{BIN}/claude");
    let status = |metadata: &str| {
        let proof = sandbox.identified(ToolId::ClaudeCode, &launcher);
        route::offer(&sandbox.context, &proof, Some(metadata)).status
    };
    assert_eq!(status("2.1.1\n"), OfferStatus::Available);
    assert_eq!(status("2.1.0"), OfferStatus::Current);
    assert_eq!(status("<html>"), OfferStatus::Unsupported);
    let settings = "home/.claude/settings.json";
    sandbox.write(settings, r#"{"autoUpdatesChannel":"stable"}"#);
    let found = route::identify(
        &sandbox.context,
        &sandbox.input(ToolId::ClaudeCode, &launcher),
    );
    assert!(
        found
            .release_url
            .is_some_and(|url| url.ends_with("/stable"))
    );
    sandbox.write(settings, r#"{"env":{"DISABLE_AUTOUPDATER":"1"}}"#);
    assert_eq!(status("2.1.1"), OfferStatus::UpdatesDisabled);
    sandbox.write(settings, "not json");
    assert_eq!(
        reason(&sandbox, ToolId::ClaudeCode, &launcher).as_deref(),
        Some("settings_unreadable")
    );
}

#[test]
fn opencode_is_offered_only_stable_version_two() {
    let sandbox = Sandbox::new();
    sandbox.script("home/.opencode/bin/opencode", "echo opencode v2.6.6");
    let launcher = "home/.opencode/bin/opencode";
    let proof = sandbox.identified(ToolId::OpenCode, launcher);
    let status = |version: &str| {
        let release = release("@opencode/cli", version);
        route::offer(&sandbox.context, &proof, Some(&release)).status
    };
    assert_eq!(status("2.7.0"), OfferStatus::Available);
    assert_eq!(status("3.0.0"), OfferStatus::Unsupported);
    assert_eq!(status("2.7.0-beta.1"), OfferStatus::Unsupported);
    sandbox.write(
        "home/.config/opencode/opencode.jsonc",
        "{ // mine\n \"autoupdate\": false, }",
    );
    assert_eq!(status("2.7.0"), OfferStatus::UpdatesDisabled);
}

#[test]
fn oh_my_pi_must_be_the_users_own_plain_binary_on_path() {
    let sandbox = Sandbox::new();
    let launcher = format!("{BIN}/omp");
    let path = sandbox.script(&launcher, "echo omp/1.4.0");
    assert_eq!(reason(&sandbox, ToolId::OhMyPi, &launcher), None);

    let mode = |mode| {
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).expect("mode");
        reason(&sandbox, ToolId::OhMyPi, &launcher)
    };
    let refused = Some("custom_location".to_owned());
    assert_eq!(mode(0o777), refused);
    assert_eq!(mode(0o555), refused);
    assert_eq!(mode(0o755), None);
    let second = sandbox.root.join("second-name");
    fs::hard_link(&path, &second).expect("hard link");
    assert_eq!(reason(&sandbox, ToolId::OhMyPi, &launcher), refused);
    fs::remove_file(&second).expect("remove link");

    let mut elsewhere = sandbox.context.clone();
    elsewhere.env.insert("PATH".into(), "/usr/bin".into());
    let input = sandbox.input(ToolId::OhMyPi, &launcher);
    assert_eq!(route::identify(&elsewhere, &input).reason_code, refused);
}

#[test]
fn a_packaged_oh_my_pi_can_only_be_checked() {
    let sandbox = Sandbox::new();
    let program = sandbox.script(
        "bun/node_modules/@oh-my-pi/pi-coding-agent/src/cli.ts",
        r#"case "$*" in
--version) echo omp/1.4.0 ;;
"update --check") printf 'Current version: 1.4.0\nNew version available: 1.5.0\n' ;;
*) exit 9 ;;
esac"#,
    );
    sandbox.link(program, &format!("{BIN}/omp"));
    let input = sandbox.input(ToolId::OhMyPi, &format!("{BIN}/omp"));
    let found = route::identify(&sandbox.context, &input);
    assert_eq!(found.reason_code.as_deref(), Some("manual_installer"));
    assert!(found.command.is_empty() && !found.update_enabled);
    let proof = found.proof.expect("proof");
    assert_eq!(proof.installer, InstallerKind::Unsupported);
    let offered = route::offer(&sandbox.context, &proof, None);
    assert_eq!(offered.status, OfferStatus::Available);
}
