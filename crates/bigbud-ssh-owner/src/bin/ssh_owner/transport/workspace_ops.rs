//! Workspace verbs of one target transport. Split from `transport.rs`; each
//! method only delegates to its `workspace` module with this transport.

use super::{ErrorCode, Transport, v1, workspace};

impl Transport {
    pub(crate) fn read_workspace(
        &self,
        operand: &v1::WorkspaceRead,
    ) -> Result<v1::WorkspaceFile, ErrorCode> {
        workspace::read(self, operand)
    }

    pub(crate) fn list_workspace_directory(
        &self,
        operand: &v1::WorkspaceList,
    ) -> Result<v1::WorkspaceDirectory, ErrorCode> {
        workspace::directory::list(self, operand)
    }

    pub(crate) fn snapshot_workspace_directory(
        &self,
        operand: &v1::WorkspaceList,
    ) -> Result<v1::WorkspaceSnapshotResult, ErrorCode> {
        workspace::snapshot::snapshot(self, operand)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn snapshot_workspace_directory_cancellable(
        &self,
        operand: &v1::WorkspaceList,
        cancelled: impl Fn() -> bool,
    ) -> Result<v1::WorkspaceSnapshotResult, ErrorCode> {
        workspace::snapshot::snapshot_cancellable(self, operand, cancelled)
    }

    pub(crate) fn index_workspace(
        &self,
        operand: &v1::WorkspaceIndex,
    ) -> Result<v1::WorkspaceIndexResult, ErrorCode> {
        workspace::index::index(self, operand)
    }

    pub(crate) fn write_workspace(&self, operand: &v1::WorkspaceWrite) -> Result<(), ErrorCode> {
        workspace::write::write(self, operand)
    }

    pub(crate) fn create_workspace_directory(
        &self,
        operand: &v1::WorkspaceCreateDirectory,
    ) -> Result<v1::WorkspaceEntryMutation, ErrorCode> {
        workspace::directory_ops::create_directory(self, operand)
    }

    pub(crate) fn delete_workspace_entry(
        &self,
        operand: &v1::WorkspaceDeleteEntry,
    ) -> Result<v1::WorkspaceEntryMutation, ErrorCode> {
        workspace::directory_ops::delete_entry(self, operand)
    }

    pub(crate) fn search_workspace_contents(
        &self,
        operand: &v1::WorkspaceContentSearch,
    ) -> Result<v1::WorkspaceContentMatches, ErrorCode> {
        workspace::search::search(self, operand)
    }

    pub(crate) fn execute_workspace_git(
        &self,
        operand: &v1::WorkspaceGit,
    ) -> Result<v1::WorkspaceGitResult, ErrorCode> {
        workspace::git::execute(self, operand)
    }
}
