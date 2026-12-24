//! `ScreenModel`: the host-side terminal screen (R1). The scanner splits output into tokens,
//! the grid holds what they draw, and the tracker holds the state around it (see `mod.rs`).

use super::copy::ScreenCopy;
use super::grid::Screen;
use super::query::{self, DetectedQuery, ReplyContext};
use super::scanner::Scanner;
use super::serialize::{ScreenSnapshot, SnapshotError, SnapshotLimits};
use super::tracker::Tracker;

#[path = "model.feed.rs"]
mod feed;
#[path = "model.modes.rs"]
mod modes;
#[path = "model.text.rs"]
mod text;

/// Scrollback rows kept by default (§8.4).
pub const DEFAULT_SCROLLBACK_ROWS: usize = 1_000;
/// Upper bound accepted from `PtyCreateRequest.screen_scrollback_rows`.
pub const MAX_SCROLLBACK_ROWS: usize = 10_000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ScreenError {
    #[error("terminal geometry must be at least 1x1 (got {cols}x{rows})")]
    InvalidGeometry { cols: u16, rows: u16 },
    #[error("screen scrollback of {0} rows exceeds the {MAX_SCROLLBACK_ROWS}-row limit")]
    ScrollbackTooLarge(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScreenGeometry {
    pub cols: u16,
    pub rows: u16,
}

/// Queries found in one feed, in stream order, with the state their replies depend on.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeedOutput {
    pub queries: Vec<DetectedQuery>,
}

pub struct ScreenModel {
    pub(crate) screen: Screen,
    pub(crate) scanner: Scanner,
    pub(crate) tracker: Tracker,
}

fn check_geometry(cols: u16, rows: u16) -> Result<(), ScreenError> {
    if cols == 0 || rows == 0 {
        return Err(ScreenError::InvalidGeometry { cols, rows });
    }
    Ok(())
}

impl ScreenModel {
    pub fn new(cols: u16, rows: u16, scrollback_rows: usize) -> Result<Self, ScreenError> {
        check_geometry(cols, rows)?;
        if scrollback_rows > MAX_SCROLLBACK_ROWS {
            return Err(ScreenError::ScrollbackTooLarge(scrollback_rows));
        }
        Ok(Self {
            screen: Screen::new(cols, rows, scrollback_rows),
            scanner: Scanner::default(),
            tracker: Tracker::default(),
        })
    }

    pub fn geometry(&self) -> ScreenGeometry {
        let (cols, rows) = self.screen.size();
        ScreenGeometry { cols, rows }
    }

    pub fn scrollback_capacity(&self) -> usize {
        self.screen.history_cap()
    }

    pub fn alternate_screen(&self) -> bool {
        self.screen.alternate_active()
    }

    /// Applies PTY output and returns the queries it contains. Never blocks or allocates per
    /// byte; incomplete sequences are held (at most 16 KiB) until the next feed.
    pub fn feed(&mut self, bytes: &[u8]) -> FeedOutput {
        feed::feed(self, bytes)
    }

    /// Resizes like xterm.js: scroll regions reset; a width change marks every existing row as
    /// written before it (the grid cuts lines, xterm.js reflows them).
    pub fn resize(&mut self, cols: u16, rows: u16) -> Result<(), ScreenError> {
        check_geometry(cols, rows)?;
        let before = self.geometry();
        if before == (ScreenGeometry { cols, rows }) {
            return Ok(());
        }
        self.screen.resize(cols, rows);
        self.tracker.resize_tab_stops(cols);
        if before.cols != cols {
            let boundary = self.screen.normal().absolute_top() + u64::from(rows);
            self.tracker
                .marks
                .width_changed(self.alternate_screen(), boundary);
        }
        Ok(())
    }

    /// The immutable copy taken at a snapshot fence (F1). Serializing it never touches `self`.
    pub fn copy(&self, through_sequence: u64) -> ScreenCopy {
        ScreenCopy {
            screen: self.screen.clone(),
            tracker: self.tracker.clone(),
            pending_tail: self.scanner.pending_tail().into_owned(),
            through_sequence,
            estimated_bytes: self.estimated_bytes(),
        }
    }

    /// Copies and serializes in one step (tests, checkpoints, and callers without an actor).
    pub fn snapshot(&self, limits: &SnapshotLimits) -> Result<ScreenSnapshot, SnapshotError> {
        self.copy(0).serialize(limits)
    }

    /// Marks the model as rebuilt from output that did not start at a reset boundary.
    pub fn mark_partial(&mut self) {
        self.tracker.partial = true;
    }

    pub fn is_partial(&self) -> bool {
        self.tracker.partial
    }

    /// Heap held by the lines, their joined characters and unfinished sequences.
    pub fn estimated_bytes(&self) -> usize {
        self.screen.heap_bytes() + self.scanner.held_bytes() + self.tracker.shell_marks.heap_bytes()
    }

    pub fn query_reply(&self, query: &DetectedQuery, context: &ReplyContext) -> Option<Vec<u8>> {
        query::reply(query, context)
    }
}
