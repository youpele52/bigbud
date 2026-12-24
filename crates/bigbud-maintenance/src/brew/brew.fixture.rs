//! A pretend Homebrew: a script and the folders the real one would create.

use crate::context::fixture::Sandbox;
use crate::protocol::{Candidate, IdentifyInput, InstallationProof, ToolId};
use crate::route::find;

pub(crate) const CHECKSUM: &str =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const MANAGER: &str = r#"
here=$(cd "$(dirname "$0")/.." && pwd)
echo "$*" >> "$here/calls"
case "$*" in
  "upgrade --dry-run "*) cat "$here/preview" ;;
  "info --json=v2 "*) cat "$here/info" ;;
  "services info "*) cat "$here/service" ;;
  "services restart "*) . "$here/restart" ;;
  "update") ;;
  "upgrade "*) . "$here/upgrade" ;;
  *) exit 64 ;;
esac"#;

impl Sandbox {
    pub fn homebrew(&self) {
        self.script("brew/bin/brew", MANAGER);
    }

    /// Installs one formula version the way Homebrew lays it out, and links it.
    pub fn formula(&self, name: &str, command: &str, folder: &str, recorded: &str) {
        let keg = format!("brew/Cellar/{name}/{folder}");
        let program = self.script(
            &format!("{keg}/bin/{command}"),
            &format!("echo '{command} version {} (2026-10-01)'", recorded),
        );
        self.write(
            &format!("{keg}/INSTALL_RECEIPT.json"),
            &format!(
                r#"{{"source":{{"tap":"homebrew/core","versions":{{"stable":"{recorded}"}}}}}}"#
            ),
        );
        self.link(program, &format!("brew/bin/{command}"));
    }

    /// GitHub CLI 1.0.0, with a manager that can upgrade it to 2.0.0.
    pub fn github(&self) -> InstallationProof {
        self.homebrew();
        self.formula("gh", "gh", "1.0.0", "1.0.0");
        self.write(
            "brew/preview",
            "==> Would upgrade 1 requested outdated package\ngh 1.0.0 -> 2.0.0 (14MB)\n",
        );
        self.write("brew/upgrade", &self.upgrade_to("2.0.0"));
        self.identified(ToolId::GitHubCli, "brew/bin/gh")
    }

    pub fn upgrade_to(&self, version: &str) -> String {
        format!(
            r#"keg="$here/Cellar/gh/{version}"
mkdir -p "$keg/bin"
printf '#!/bin/sh\necho "gh version {version} (date)"\n' > "$keg/bin/gh"
chmod 755 "$keg/bin/gh"
printf '{{"source":{{"tap":"homebrew/core","versions":{{"stable":"{version}"}}}}}}' > "$keg/INSTALL_RECEIPT.json"
ln -sf "$keg/bin/gh" "$here/bin/gh"
"#
        )
    }

    pub fn input(&self, tool: ToolId, launcher: &str) -> IdentifyInput {
        IdentifyInput {
            installation_id: "selected".to_owned(),
            tool,
            launcher_path: self.root.join(launcher).display().to_string(),
            manager_path: None,
            user_command: None,
        }
    }

    pub fn identified(&self, tool: ToolId, launcher: &str) -> InstallationProof {
        find(&self.context, &self.input(tool, launcher))
            .expect("fixture installation")
            .proof
    }

    pub fn calls(&self, prefix: &str) -> usize {
        std::fs::read_to_string(self.root.join("brew/calls"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.starts_with(prefix))
            .count()
    }
}

pub(crate) fn candidate(proof: &InstallationProof, version: &str) -> Candidate {
    Candidate {
        version: version.to_owned(),
        digest: CHECKSUM.to_owned(),
        source: proof.source.clone().expect("source"),
        channel: proof.channel.clone().expect("channel"),
        compatible: true,
        pinned: false,
        exact_package_id: proof.package_id.clone(),
    }
}
