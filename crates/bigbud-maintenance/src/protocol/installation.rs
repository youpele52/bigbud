use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolId {
    Codex,
    ClaudeCode,
    OpenCode,
    Copilot,
    CliProxyApi,
    Pi,
    Devin,
    Cursor,
    MuseCode,
    GitHubCli,
    Poppler,
    Tesseract,
    Antigravity,
    OhMyPi,
    /// Any other program, updated only by a command the user typed.
    Custom,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallerKind {
    HomebrewFormula,
    HomebrewCask,
    GlobalNpm,
    GlobalPnpm,
    GlobalBun,
    GlobalYarn,
    Winget,
    Scoop,
    Chocolatey,
    Native,
    UserCommand,
    Unsupported,
}

/// Whether an update replaces files that a running session may still need.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStyle {
    SideBySide,
    InPlace,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct InstallationProof {
    pub installation_id: String,
    pub tool: ToolId,
    pub installer: InstallerKind,
    pub launcher_path: String,
    pub canonical_target: String,
    pub observed_version: Option<String>,
    pub package_id: Option<String>,
    pub manager_path: Option<String>,
    pub manager_identity: Option<String>,
    pub source: Option<String>,
    pub scope: Option<String>,
    pub prefix: Option<String>,
    pub channel: Option<String>,
    pub pinned: bool,
    pub ownership_proof: String,
    pub evidence_digest: String,
    #[serde(default)]
    pub update_style: Option<UpdateStyle>,
    /// Set only for `user_command`: what the user typed.
    #[serde(default)]
    pub user_command: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Candidate {
    pub version: String,
    pub digest: String,
    pub source: String,
    pub channel: String,
    pub compatible: bool,
    pub pinned: bool,
    pub exact_package_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct IdentifyInput {
    pub installation_id: String,
    pub tool: ToolId,
    pub launcher_path: String,
    #[serde(default)]
    pub manager_path: Option<String>,
    /// Replaces whatever installer this copy came from.
    #[serde(default)]
    pub user_command: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReleaseFormat {
    Json,
    Text,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Identified {
    pub proof: Option<InstallationProof>,
    /// Why this installation cannot be updated from bigbud. Null when it can.
    pub reason_code: Option<String>,
    pub update_enabled: bool,
    pub auto_install_enabled: bool,
    pub installer_label: String,
    pub command: Vec<String>,
    /// The application fetches this. Null means the tool itself reports its offer.
    pub release_url: Option<String>,
    pub release_format: Option<ReleaseFormat>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OfferStatus {
    Available,
    Current,
    Pinned,
    UpdatesDisabled,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Offered {
    pub status: OfferStatus,
    pub candidate: Option<Candidate>,
    pub reason_code: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UsageClass {
    ManagedService,
    Bigbud,
    Other,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct UsedBy {
    pub pid: u32,
    pub start_time: u64,
    pub class: UsageClass,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Usage {
    /// False when a process that may be running this tool could not be read.
    pub confirmed: bool,
    pub processes: Vec<UsedBy>,
}
