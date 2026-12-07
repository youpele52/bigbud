use std::os::unix::ffi::OsStrExt;

use bigbud_transfer::validate_relative;

use crate::workspace::{WorkspaceError, WorkspaceRoot};

use super::stage::{TransferStage, hex, join_path, verify_private_directory};

impl TransferStage {
    /// Opens the U3 root at `<home>/.bigbud/transfers/<scope>/<id>/`.
    pub fn open_terminal(scope: &[u8], transfer_id: [u8; 16]) -> Result<Self, WorkspaceError> {
        let home = std::env::var_os("HOME").ok_or_else(invalid_scope)?;
        Self::open_terminal_at(home, scope, transfer_id)
    }

    pub(super) fn open_terminal_at(
        home: impl AsRef<std::path::Path>,
        scope: &[u8],
        transfer_id: [u8; 16],
    ) -> Result<Self, WorkspaceError> {
        validate_relative(scope).map_err(|_| invalid_scope())?;
        if scope.contains(&b'/') {
            return Err(invalid_scope());
        }
        let workspace = WorkspaceRoot::open(home).map_err(|error| {
            WorkspaceError::InvalidPath(format!("could not resolve the transfer home: {error}"))
        })?;
        let bigbud = workspace.open_or_create_directory_bytes(b".bigbud")?;
        verify_private_directory(&bigbud)?;
        let transfers = workspace.open_or_create_directory_bytes(b".bigbud/transfers")?;
        verify_private_directory(&transfers)?;
        let scope_root = join_path(b".bigbud/transfers", scope);
        let scope_directory = workspace.open_or_create_directory_bytes(&scope_root)?;
        verify_private_directory(&scope_directory)?;
        let stage_name = hex(&transfer_id).into_bytes();
        // Terminal stages are created unlocked, so no lock wait ever applies to them.
        TransferStage::open_named(
            &workspace,
            &scope_root,
            &stage_name,
            transfer_id,
            false,
            std::time::Duration::ZERO,
        )
    }

    /// Absolute root for U3 path insertion; bytes preserve a non-UTF-8 home path.
    pub fn absolute_root_bytes(&self) -> Vec<u8> {
        let mut absolute = self.workspace().root().as_os_str().as_bytes().to_vec();
        if !absolute.ends_with(b"/") {
            absolute.push(b'/');
        }
        absolute.extend_from_slice(self.relative_root());
        absolute
    }
}

fn invalid_scope() -> WorkspaceError {
    WorkspaceError::InvalidPath("invalid terminal transfer scope or home".to_owned())
}
