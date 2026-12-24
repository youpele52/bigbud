//! Snapshot serializer (§8.4, §15 R1). Output order: reset, normal scrollback and screen,
//! the normal screen's saved cursor and region, the alternate screen, the active region,
//! cursor and SGR, input modes, then the character sets. The alternate screen's saved
//! cursor goes before the normal one's when its character set copy is shorter (see
//! `serialize.charsets.rs`). The pending escape tail is returned separately and is written
//! last by the client (`PtyScreenSnapshotHeader.pending_escape_tail`).

use super::copy::ScreenCopy;
use super::fidelity::{Exclusion, ExclusionKind, FidelityReport};
use super::grid::Buffer;
use super::marks::{MarkKind, Marks};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

#[path = "serialize.charsets.rs"]
mod charsets;
#[path = "serialize.rows.rs"]
pub(crate) mod rows;
#[path = "serialize.state.rs"]
mod state;

use rows::{utf16_units, write_row};

/// The web contract's `TERMINAL_RECOVERY_ANSI_MAX_CHARS`.
pub const MAX_ANSI_UTF16_UNITS: usize = 1_048_576;
pub const MAX_ANSI_UTF8_BYTES: usize = 3 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SnapshotLimits {
    pub max_utf16_units: usize,
    pub max_utf8_bytes: usize,
    pub max_scrollback_rows: usize,
}

impl Default for SnapshotLimits {
    fn default() -> Self {
        Self {
            max_utf16_units: MAX_ANSI_UTF16_UNITS,
            max_utf8_bytes: MAX_ANSI_UTF8_BYTES,
            max_scrollback_rows: usize::MAX,
        }
    }
}

impl SnapshotLimits {
    /// Request values clamped to the protocol caps; zero means "use the cap".
    pub fn from_request(
        max_ansi_units: u32,
        max_utf8_bytes: u32,
        max_scrollback_rows: u32,
    ) -> Self {
        let clamp = |requested: u32, cap: usize| match usize::try_from(requested) {
            Ok(0) | Err(_) => cap,
            Ok(value) => value.min(cap),
        };
        Self {
            max_utf16_units: clamp(max_ansi_units, MAX_ANSI_UTF16_UNITS),
            max_utf8_bytes: clamp(max_utf8_bytes, MAX_ANSI_UTF8_BYTES),
            max_scrollback_rows: clamp(max_scrollback_rows, usize::MAX),
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SnapshotError {
    #[error("the visible screen alone needs {bytes} bytes / {units} UTF-16 units, over the limits")]
    VisibleExceedsLimits { bytes: usize, units: usize },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScreenSnapshot {
    pub through_sequence: u64,
    pub cols: u16,
    pub rows: u16,
    /// Scrollback rows included in `ansi`.
    pub scrollback_rows: u32,
    pub alternate_screen: bool,
    pub fidelity: FidelityReport,
    pub ansi: String,
    pub utf16_units: usize,
    /// Written by the client after `ansi`, before live output after `through_sequence`.
    pub pending_escape_tail: Vec<u8>,
    /// Marks re-expressed for a model restored from this snapshot (checkpoints).
    pub(crate) restored_marks: Marks,
}

impl ScreenSnapshot {
    /// SHA-256 of `ansi`, as carried in `PtyScreenSnapshotHeader.sha256`.
    pub fn sha256(&self) -> [u8; 32] {
        Sha256::digest(self.ansi.as_bytes()).into()
    }
}

pub(crate) fn serialize(
    copy: ScreenCopy,
    limits: &SnapshotLimits,
) -> Result<ScreenSnapshot, SnapshotError> {
    let ScreenCopy {
        screen,
        tracker,
        pending_tail,
        through_sequence,
        ..
    } = copy;
    let (cols, rows) = screen.size();
    let alternate = screen.alternate_active();
    let normal = screen.normal();
    let active = state::ActiveState {
        buffer: screen.active(),
        cursor: screen.cursor(),
        attrs: screen.attrs(),
        origin: screen.origin,
        modes: screen.modes,
    };

    let mut alt_block = String::new();
    if alternate {
        write_rows(&mut alt_block, screen.alternate(), 0, cols, None);
    }
    let scrollback = normal.history_len();
    let skip = scrollback.saturating_sub(limits.max_scrollback_rows);
    let mut body = String::new();
    // Byte offsets suffice: count UTF-16 for individual rows only when a cap forces a trim.
    let mut history_ends = Vec::with_capacity(scrollback - skip);
    write_rows(&mut body, normal, skip, cols, Some(&mut history_ends));
    history_ends.truncate(scrollback - skip);

    let normal_saved = normal.saved_position();
    let (normal_state, alt_state) = (tracker.saved_state(0), tracker.saved_state(1));
    // xterm.js keeps the inactive alternate screen's saved cursor across sessions.
    let alt_saved = Some(screen.alternate().saved_position())
        .filter(|saved| state::needs_saved(*saved, alt_state));
    // xterm.js's character set array only grows, so the shorter saved copy goes first.
    let alt_first = alt_saved.is_some() && alt_state.charsets.len() < normal_state.charsets.len();
    let (early_alt, late_alt) = if alt_first {
        (alt_saved, None)
    } else {
        (None, alt_saved)
    };

    let prefix = "\x1bc";
    let mut suffix = String::new();
    let mut charsets = charsets::CharsetWriter::new();
    if early_alt.is_some() {
        // Rows end with their own attributes; the alternate screen fills with the default.
        suffix.push_str("\x1b[m");
    }
    state::write_inactive_alternate(&mut suffix, early_alt, alt_state, None, &mut charsets);
    state::write_saved(&mut suffix, normal_saved, normal_state, &mut charsets);
    if alternate {
        if let Some((top, bottom)) = normal.region() {
            let _ = write!(suffix, "\x1b[{};{}r", top + 1, bottom + 1);
        }
        state::write_kitty(&mut suffix, tracker.kitty.first());
        state::write_tab_stops(&mut suffix, &tracker, 0);
        suffix.push_str("\x1b[?47h\x1b[H");
        suffix.push_str(&alt_block);
        if let Some(saved) = late_alt {
            state::write_saved(&mut suffix, saved, alt_state, &mut charsets);
        }
        state::write_kitty(&mut suffix, tracker.kitty.get(1));
    } else {
        state::write_kitty(&mut suffix, tracker.kitty.first());
        state::write_inactive_alternate(
            &mut suffix,
            late_alt,
            alt_state,
            tracker.kitty.get(1),
            &mut charsets,
        );
    }
    state::write_active(&mut suffix, &active, &tracker, cols, &mut charsets);
    // xterm.js ignores OSC 133, so restored pixels are unchanged; bigbud's view reads it.
    tracker.shell_marks.write_restored(&mut suffix);

    // Drop the oldest scrollback rows until both caps hold; never the visible rows.
    let fixed_bytes = prefix.len() + suffix.len();
    let fixed_units = utf16_units(prefix) + utf16_units(&suffix);
    let total_units = fixed_units + utf16_units(&body);
    let mut dropped = 0usize;
    let mut dropped_bytes = 0usize;
    let mut dropped_units = 0usize;
    while fixed_bytes + body.len() - dropped_bytes > limits.max_utf8_bytes
        || total_units - dropped_units > limits.max_utf16_units
    {
        let Some(&end) = history_ends.get(dropped) else {
            return Err(SnapshotError::VisibleExceedsLimits {
                bytes: fixed_bytes + body.len() - dropped_bytes,
                units: total_units - dropped_units,
            });
        };
        dropped_units += utf16_units(body.get(dropped_bytes..end).unwrap_or_default());
        dropped_bytes = end;
        dropped += 1;
    }
    let mut ansi = String::with_capacity(fixed_bytes + body.len() - dropped_bytes);
    ansi.push_str(prefix);
    ansi.push_str(body.get(dropped_bytes..).unwrap_or_default());
    ansi.push_str(&suffix);

    let emitted_scrollback = scrollback - skip - dropped;
    let normal_top = normal.absolute_top();
    let first_emitted = normal_top - u64::try_from(emitted_scrollback).unwrap_or(0);
    let emitted = Some((first_emitted, normal_top + u64::from(rows) - 1));
    let alt_rows = if alternate { rows } else { 0 };
    let fidelity = fidelity_report(&tracker, emitted, alt_rows, dropped, charsets.exact());
    Ok(ScreenSnapshot {
        through_sequence,
        cols,
        rows,
        scrollback_rows: u32::try_from(emitted_scrollback).unwrap_or(u32::MAX),
        alternate_screen: alternate,
        fidelity,
        utf16_units: total_units - dropped_units,
        ansi,
        pending_escape_tail: pending_tail,
        restored_marks: tracker.marks.rebase(first_emitted),
    })
}

/// Writes the lines from index `skip` on, separated by line breaks except where one continues
/// the previous. `ends` receives the output length after each line.
fn write_rows(
    out: &mut String,
    buffer: &Buffer,
    skip: usize,
    cols: u16,
    mut ends: Option<&mut Vec<usize>>,
) {
    let mut lines = buffer.lines_from(skip).peekable();
    let mut after_wrap = false;
    while let Some((row, wrapped)) = lines.next() {
        write_row(out, row, wrapped, cols, after_wrap);
        after_wrap = wrapped;
        if !wrapped && lines.peek().is_some() {
            out.push_str("\r\n");
        }
        if let Some(ends) = ends.as_deref_mut() {
            ends.push(out.len());
        }
    }
}

fn fidelity_report(
    tracker: &super::tracker::Tracker,
    emitted: Option<(u64, u64)>,
    alt_rows: u16,
    dropped: usize,
    charsets_exact: bool,
) -> FidelityReport {
    let marks = &tracker.marks;
    let mut exclusions = Vec::new();
    for (kind, rows) in [
        (
            ExclusionKind::ReflowAfterWidthChange,
            marks.reflow_rows(emitted, alt_rows),
        ),
        (
            ExclusionKind::Osc8LinkTargets,
            marks.count(MarkKind::Osc8Link, emitted, alt_rows),
        ),
        (
            ExclusionKind::UnsupportedAttributes,
            marks.count(MarkKind::UnsupportedAttribute, emitted, alt_rows),
        ),
        (
            ExclusionKind::UnsupportedModes,
            marks.count(MarkKind::UnsupportedMode, emitted, alt_rows),
        ),
    ] {
        if rows > 0 {
            exclusions.push(Exclusion { kind, rows });
        }
    }
    if tracker.kitty_in_use() {
        exclusions.push(Exclusion {
            kind: ExclusionKind::KittyKeyboardHostOnly,
            rows: 0,
        });
    }
    if !charsets_exact {
        exclusions.push(Exclusion {
            kind: ExclusionKind::CharsetState,
            rows: 0,
        });
    }
    let trimmed = u32::try_from(dropped).unwrap_or(u32::MAX);
    FidelityReport::new(tracker.partial, trimmed, exclusions)
}
