//! Workspace verbs of one target transport. Split from `transport.rs`; each
//! method only delegates to its `workspace` module with this transport.

use super::{ErrorCode, Transport, v1, workspace};

impl Transport {
    pub(crate) fn read_workspace(
        &self,
        operand: &v1::ProofWorkspaceRead,
    ) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
        workspace::read(self, operand)
    }

    pub(crate) fn list_workspace_directory(
        &self,
        operand: &v1::ProofWorkspaceList,
    ) -> Result<v1::ProofWorkspaceDirectory, ErrorCode> {
        workspace::directory::list(self, operand)
    }

    pub(crate) fn snapshot_workspace_directory(
        &self,
        operand: &v1::ProofWorkspaceList,
    ) -> Result<v1::ProofWorkspaceSnapshotResult, ErrorCode> {
        workspace::snapshot::snapshot(self, operand)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn snapshot_workspace_directory_cancellable(
        &self,
        operand: &v1::ProofWorkspaceList,
        cancelled: impl Fn() -> bool,
    ) -> Result<v1::ProofWorkspaceSnapshotResult, ErrorCode> {
        workspace::snapshot::snapshot_cancellable(self, operand, cancelled)
    }

    pub(crate) fn index_workspace(
        &self,
        operand: &v1::ProofWorkspaceIndex,
    ) -> Result<v1::ProofWorkspaceIndexResult, ErrorCode> {
        workspace::index::index(self, operand)
    }

    pub(crate) fn write_workspace(
        &self,
        operand: &v1::ProofWorkspaceWrite,
    ) -> Result<(), ErrorCode> {
        workspace::write::write(self, operand)
    }

    pub(crate) fn create_workspace_directory(
        &self,
        operand: &v1::ProofWorkspaceCreateDirectory,
    ) -> Result<v1::ProofWorkspaceEntryMutation, ErrorCode> {
        workspace::directory_ops::create_directory(self, operand)
    }

    pub(crate) fn delete_workspace_entry(
        &self,
        operand: &v1::ProofWorkspaceDeleteEntry,
    ) -> Result<v1::ProofWorkspaceEntryMutation, ErrorCode> {
        workspace::directory_ops::delete_entry(self, operand)
    }

    pub(crate) fn search_workspace_contents(
        &self,
        operand: &v1::ProofWorkspaceContentSearch,
    ) -> Result<v1::ProofWorkspaceContentMatches, ErrorCode> {
        workspace::search::search(self, operand)
    }

    pub(crate) fn execute_workspace_git(
        &self,
        operand: &v1::ProofWorkspaceGit,
    ) -> Result<v1::ProofWorkspaceGitResult, ErrorCode> {
        workspace::git::execute(self, operand)
    }
}
