use crate::workspace::WorkspaceError;
use std::fs::File;

use super::{TransferStage, join_path, split_parent};

impl TransferStage {
    /// Opens a same-named destination basis read-only, without following symlinks.
    pub fn open_existing_basis(
        &self,
        relative_path: &[u8],
        expected_len: u64,
    ) -> Result<Option<File>, WorkspaceError> {
        bigbud_transfer::validate_relative(relative_path)
            .map_err(|error| WorkspaceError::InvalidPath(error.to_string()))?;
        let Some((destination, _stage_name)) = split_parent(&self.relative_root) else {
            return Err(WorkspaceError::InvalidPath(
                "invalid transfer stage root".to_owned(),
            ));
        };
        let basis_path = join_path(destination, relative_path);
        let file = match self.workspace.open_file_bytes(&basis_path) {
            Ok(file) => file,
            Err(WorkspaceError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(WorkspaceError::Io(error))
                if matches!(
                    error.raw_os_error(),
                    Some(libc::ELOOP) | Some(libc::EISDIR) | Some(libc::ENOTDIR)
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        let metadata = file.metadata().map_err(WorkspaceError::Io)?;
        if !metadata.is_file() || metadata.len() != expected_len {
            return Ok(None);
        }
        Ok(Some(file))
    }
}
