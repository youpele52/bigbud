//! Every typed owner error code and its golden record name (`error_<name>`).

use super::v1::ErrorCode;

pub(crate) const ERROR_CODES: &[(&str, ErrorCode)] = &[
    ("owner_unavailable", ErrorCode::OwnerUnavailable),
    ("operation_denied", ErrorCode::OperationDenied),
    ("invalid_operands", ErrorCode::InvalidOperands),
    ("target_disconnected", ErrorCode::TargetDisconnected),
    ("config_unsupported", ErrorCode::ConfigUnsupported),
    ("trust_required", ErrorCode::TrustRequired),
    ("host_key_changed", ErrorCode::HostKeyChanged),
    ("trust_store_read_only", ErrorCode::TrustStoreReadOnly),
    ("auth_required", ErrorCode::AuthRequired),
    ("transport_lost", ErrorCode::TransportLost),
    ("list_failed", ErrorCode::ListFailed),
    ("stale_generation", ErrorCode::StaleGeneration),
    ("storage_unavailable", ErrorCode::StorageUnavailable),
    ("outcome_unknown", ErrorCode::OutcomeUnknown),
    ("list_timed_out", ErrorCode::ListTimedOut),
    ("list_cancelled", ErrorCode::ListCancelled),
    ("health_cancelled", ErrorCode::HealthCancelled),
    ("list_path_unavailable", ErrorCode::ListPathUnavailable),
    ("list_invalid_output", ErrorCode::ListInvalidOutput),
    ("session_quota", ErrorCode::SessionQuota),
    (
        "windows_password_unsupported",
        ErrorCode::WindowsPasswordUnsupported,
    ),
    (
        "keyboard_interactive_unsupported",
        ErrorCode::KeyboardInteractiveUnsupported,
    ),
    (
        "owner_retirement_unverified",
        ErrorCode::OwnerRetirementUnverified,
    ),
    ("pane_unrecoverable", ErrorCode::PaneUnrecoverable),
    ("target_host_unresolved", ErrorCode::TargetHostUnresolved),
    (
        "provider_executable_unavailable",
        ErrorCode::ProviderExecutableUnavailable,
    ),
    (
        "terminal_shell_unavailable",
        ErrorCode::TerminalShellUnavailable,
    ),
    ("terminal_limit", ErrorCode::TerminalLimit),
    ("owner_capacity", ErrorCode::OwnerCapacity),
    ("target_connecting", ErrorCode::TargetConnecting),
    ("workspace_file_changed", ErrorCode::WorkspaceFileChanged),
    (
        "workspace_hash_tool_unavailable",
        ErrorCode::WorkspaceHashToolUnavailable,
    ),
    ("workspace_read_timed_out", ErrorCode::WorkspaceReadTimedOut),
    (
        "workspace_host_tool_unavailable",
        ErrorCode::WorkspaceHostToolUnavailable,
    ),
    (
        "target_unreachable_timed_out",
        ErrorCode::TargetUnreachableTimedOut,
    ),
    (
        "target_unreachable_refused",
        ErrorCode::TargetUnreachableRefused,
    ),
    (
        "target_unreachable_no_route",
        ErrorCode::TargetUnreachableNoRoute,
    ),
    ("jump_host_unreachable", ErrorCode::JumpHostUnreachable),
];
