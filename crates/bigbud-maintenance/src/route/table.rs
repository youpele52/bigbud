//! One row per proven or implemented update route. A route is turned on only after gate G1 of
//! the tool updates plan has recorded evidence for it; turning one off affects no other.

use crate::protocol::{InstallerKind, ToolId};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Route {
    pub tool: ToolId,
    pub installer: InstallerKind,
    pub update: bool,
    pub auto_install: bool,
}

const RECORDED_HERE: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

const fn proven(tool: ToolId, installer: InstallerKind, auto_install: bool) -> Route {
    Route {
        tool,
        installer,
        update: true,
        auto_install,
    }
}

/// Gate G1 was recorded on Apple silicon Macs only, for manual updates. See
/// `docs/validation/2026-12-22-tool-update-routes.md`.
const fn recorded(tool: ToolId, installer: InstallerKind) -> Route {
    Route {
        tool,
        installer,
        update: RECORDED_HERE,
        auto_install: false,
    }
}

const fn waiting(tool: ToolId, installer: InstallerKind) -> Route {
    Route {
        tool,
        installer,
        update: false,
        auto_install: false,
    }
}

use InstallerKind::{
    GlobalBun, GlobalNpm, GlobalPnpm, GlobalYarn, HomebrewCask, HomebrewFormula, Native,
};

const ROUTES: [Route; 36] = [
    proven(ToolId::GitHubCli, HomebrewFormula, true),
    proven(ToolId::Poppler, HomebrewFormula, true),
    proven(ToolId::Tesseract, HomebrewFormula, true),
    proven(ToolId::OhMyPi, Native, false),
    waiting(ToolId::CliProxyApi, HomebrewFormula),
    recorded(ToolId::Codex, HomebrewCask),
    waiting(ToolId::ClaudeCode, HomebrewCask),
    waiting(ToolId::Devin, HomebrewCask),
    recorded(ToolId::ClaudeCode, Native),
    recorded(ToolId::Pi, Native),
    recorded(ToolId::Devin, Native),
    recorded(ToolId::Antigravity, Native),
    waiting(ToolId::MuseCode, Native),
    recorded(ToolId::Copilot, Native),
    waiting(ToolId::Cursor, Native),
    waiting(ToolId::OpenCode, Native),
    recorded(ToolId::Codex, GlobalNpm),
    recorded(ToolId::Codex, GlobalPnpm),
    recorded(ToolId::Codex, GlobalBun),
    recorded(ToolId::Codex, GlobalYarn),
    recorded(ToolId::ClaudeCode, GlobalNpm),
    waiting(ToolId::ClaudeCode, GlobalPnpm),
    waiting(ToolId::ClaudeCode, GlobalBun),
    waiting(ToolId::ClaudeCode, GlobalYarn),
    waiting(ToolId::OpenCode, GlobalNpm),
    waiting(ToolId::OpenCode, GlobalPnpm),
    waiting(ToolId::OpenCode, GlobalBun),
    waiting(ToolId::OpenCode, GlobalYarn),
    recorded(ToolId::Copilot, GlobalNpm),
    recorded(ToolId::Copilot, GlobalPnpm),
    recorded(ToolId::Copilot, GlobalBun),
    recorded(ToolId::Copilot, GlobalYarn),
    recorded(ToolId::Pi, GlobalNpm),
    recorded(ToolId::Pi, GlobalPnpm),
    recorded(ToolId::Pi, GlobalBun),
    recorded(ToolId::Pi, GlobalYarn),
];

pub(super) fn route(tool: ToolId, installer: InstallerKind) -> Option<Route> {
    ROUTES
        .into_iter()
        .find(|route| route.tool == tool && route.installer == installer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_routes_with_recorded_evidence_are_on() {
        let on = |auto_install: bool| -> Vec<_> {
            ROUTES
                .iter()
                .filter(|route| route.update && route.auto_install == auto_install)
                .map(|route| (route.tool, route.installer))
                .collect()
        };
        assert_eq!(
            on(true),
            [
                (ToolId::GitHubCli, HomebrewFormula),
                (ToolId::Poppler, HomebrewFormula),
                (ToolId::Tesseract, HomebrewFormula),
            ]
        );
        let mut manual = vec![(ToolId::OhMyPi, Native)];
        if RECORDED_HERE {
            manual.extend([
                (ToolId::Codex, HomebrewCask),
                (ToolId::ClaudeCode, Native),
                (ToolId::Pi, Native),
                (ToolId::Devin, Native),
                (ToolId::Antigravity, Native),
                (ToolId::Copilot, Native),
                (ToolId::Codex, GlobalNpm),
                (ToolId::Codex, GlobalPnpm),
                (ToolId::Codex, GlobalBun),
                (ToolId::Codex, GlobalYarn),
                (ToolId::ClaudeCode, GlobalNpm),
                (ToolId::Copilot, GlobalNpm),
                (ToolId::Copilot, GlobalPnpm),
                (ToolId::Copilot, GlobalBun),
                (ToolId::Copilot, GlobalYarn),
                (ToolId::Pi, GlobalNpm),
                (ToolId::Pi, GlobalPnpm),
                (ToolId::Pi, GlobalBun),
                (ToolId::Pi, GlobalYarn),
            ]);
        }
        assert_eq!(on(false), manual);
        assert!(
            ROUTES
                .iter()
                .all(|route| route.update || !route.auto_install)
        );
    }
}
