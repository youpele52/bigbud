//! Activity facts carried across an in-place host upgrade, so a quiet terminal's idle clock
//! and a pending warning continue instead of starting over.

use super::activity::{ActivityTracker, IdleWarning, OwnerHint, ViewState};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ActivityTransfer {
    pub managed: bool,
    pub created_at: u64,
    pub last_input: Option<u64>,
    pub last_output: Option<u64>,
    pub resize_applied_at: Option<u64>,
    pub view: ViewState,
    pub last_focus: Option<u64>,
    pub last_focus_end: Option<u64>,
    pub keep_open_at: Option<u64>,
    pub foreground_program: bool,
    pub owner_hint: Option<OwnerHint>,
    pub busy_changed_at: Option<u64>,
    /// The pending idle warning: `(quiet period, closes at)`.
    pub warning: Option<(u64, u64)>,
}

impl ActivityTracker {
    pub fn export(&self) -> ActivityTransfer {
        ActivityTransfer {
            managed: self.managed,
            created_at: self.created_at,
            last_input: self.last_input,
            last_output: self.last_output,
            resize_applied_at: self.resize_applied_at,
            view: self.view,
            last_focus: self.last_focus,
            last_focus_end: self.last_focus_end,
            keep_open_at: self.keep_open_at,
            foreground_program: self.foreground_program,
            owner_hint: self.owner_hint,
            busy_changed_at: self.busy_changed_at,
            warning: self
                .warning
                .map(|warning| (warning.period, warning.closes_at)),
        }
    }

    pub fn adopt(transfer: ActivityTransfer) -> Self {
        Self {
            managed: transfer.managed,
            created_at: transfer.created_at,
            last_input: transfer.last_input,
            last_output: transfer.last_output,
            resize_applied_at: transfer.resize_applied_at,
            view: transfer.view,
            last_focus: transfer.last_focus,
            last_focus_end: transfer.last_focus_end,
            keep_open_at: transfer.keep_open_at,
            foreground_program: transfer.foreground_program,
            owner_hint: transfer.owner_hint,
            busy_changed_at: transfer.busy_changed_at,
            warning: transfer
                .warning
                .map(|(period, closes_at)| IdleWarning { period, closes_at }),
        }
    }
}
