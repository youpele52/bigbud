//! E4c patch saves over Direct SSH: orphans, recent folders and their clean-up on Connect,
//! Disconnect and the next request (review rounds 1 and 2, findings 12, 4 and 5).

use std::time::{Duration, Instant};

use super::{MAX_ORPHANS, MAX_RECENT_FOLDERS, PatchLane, folder};
use crate::transport::{
    Transport,
    workspace::patch_recipe::{self as recipe, Step},
};
use crate::v1::ErrorCode;

impl PatchLane {
    pub(super) fn orphan(&mut self, root: String, path: String, id: String) {
        if self.orphans.iter().any(|(_, _, known)| *known == id) {
            return;
        }
        if self.orphans.len() < MAX_ORPHANS {
            self.orphans.push((root, path, id));
        } else {
            // Too many to name: the folder's stale sweep removes them once idle.
            self.remember(root, path);
        }
    }

    pub(super) fn remember(&mut self, root: String, path: String) {
        self.recent
            .retain(|(known_root, known)| !(*known_root == root && folder(known) == folder(&path)));
        if self.recent.len() >= MAX_RECENT_FOLDERS {
            self.recent.pop_front();
        }
        self.recent.push_back((root, path));
    }

    /// Disconnect, while the master still runs: removes every cut-off upload's staged files
    /// and sweeps the recent folders. Best effort and bounded: the first host failure stops
    /// it, and whatever is left waits for the next request (or the host's own sweep).
    pub(crate) fn clean_up(&mut self, transport: &Transport) {
        self.orphan_all();
        self.run_clean_up(transport);
    }

    /// Removes orphans, then (after a generation change) sweeps the recent folders, all within
    /// [`CLEAN_UP_DEADLINE`] (second review, finding 5). A permanent refusal (the folder is
    /// gone or no longer admitted) drops that entry; a transport failure stops the run and
    /// moves the entry to the back, so one unreachable folder never blocks the rest (finding 4).
    pub(super) fn run_clean_up(&mut self, transport: &Transport) {
        let deadline = Instant::now() + CLEAN_UP_DEADLINE;
        let left = || deadline.checked_duration_since(Instant::now());
        let mut tries = self.orphans.len();
        while tries > 0 {
            tries -= 1;
            let Some(remaining) = left() else { return };
            let Some((root, path, id)) = self.orphans.pop() else {
                break;
            };
            let step = Step::Abort;
            match recipe::run_detailed(transport, &root, &path, &id, &step, Some(remaining)) {
                Ok(_) => {}
                Err(failure) if permanent(failure) => {}
                Err(_) => {
                    self.orphans.insert(0, (root, path, id));
                    return;
                }
            }
        }
        if !self.sweep_due || !self.orphans.is_empty() {
            return;
        }
        let mut tries = self.recent.len();
        while tries > 0 {
            tries -= 1;
            let Some(remaining) = left() else { return };
            let Some((root, path)) = self.recent.pop_front() else {
                break;
            };
            let id = recipe::NO_UPLOAD;
            match recipe::run_detailed(transport, &root, &path, id, &Step::Sweep, Some(remaining)) {
                Ok(_) => self.recent.push_back((root, path)),
                Err(failure) if permanent(failure) => {}
                Err(_) => {
                    self.recent.push_back((root, path));
                    return;
                }
            }
        }
        self.sweep_due = false;
    }
}

/// The overall bound of one clean-up run (each step within it is at most 10 s).
const CLEAN_UP_DEADLINE: Duration = Duration::from_secs(12);

/// A launched step the host refused for good: the path is gone or no longer admitted.
pub(super) fn permanent(failure: recipe::Failure) -> bool {
    failure.launched
        && matches!(
            failure.code,
            ErrorCode::WorkspacePathDenied
                | ErrorCode::InvalidOperands
                | ErrorCode::WorkspaceWriteFailed
        )
}
