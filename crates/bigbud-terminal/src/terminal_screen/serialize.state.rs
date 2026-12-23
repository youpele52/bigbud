//! Cursor, attributes and modes written after the screen contents.

use super::super::grid::{Buffer, CellAttrs, InputModes, MouseEncoding, MouseMode};
use super::super::tracker::{SavedState, Tracker, extras_codes};
use super::charsets::CharsetWriter;
use super::rows::set_attrs;
use std::fmt::Write as _;

/// The active screen's cursor and state.
pub(super) struct ActiveState<'a> {
    pub(super) buffer: &'a Buffer,
    pub(super) cursor: (u16, u16),
    pub(super) attrs: CellAttrs,
    pub(super) origin: bool,
    pub(super) modes: InputModes,
}

/// The cell to print again so the client cursor ends past the last column (pending wrap).
struct WrapCell {
    col: u16,
    contents: String,
    attrs: CellAttrs,
}

/// A pending wrap is a cursor column past the last one.
fn wrap_cell(buffer: &Buffer, (y, x): (u16, u16), cols: u16) -> Option<WrapCell> {
    let last = cols.checked_sub(1).filter(|_| x >= cols)?;
    let row = buffer.line(y)?;
    let end = row.cell(last);
    // A mark without a base has the last cell to itself; half a wide character does not.
    let col = if end.is_spacer() && !end.has_contents() {
        last.saturating_sub(1)
    } else {
        last
    };
    let cell = row.cell(col);
    let mut contents = String::new();
    let attrs = if cell.has_contents() {
        row.push_text(col, &mut contents);
        cell.attrs()
    } else {
        contents.push(' ');
        CellAttrs::blank(cell.bg())
    };
    Some(WrapCell {
        col,
        contents,
        attrs,
    })
}

/// Positions, sets the attributes and the character sets and wraparound mode DECSC also saves
/// in xterm.js, saves, then resets them.
pub(super) fn write_saved(
    out: &mut String,
    (row, col): (u16, u16),
    modes: SavedState,
    charsets: &mut CharsetWriter,
) {
    let mut current = CellAttrs::default();
    out.push_str("\x1b[m");
    move_to(out, &mut current, u32::from(row) + 1, col, None);
    set_attrs(out, &mut current, modes.attrs);
    charsets.apply(out, modes.charsets);
    if !modes.autowrap {
        out.push_str("\x1b[?7l");
    }
    out.push_str("\x1b7\x1b[m");
    charsets.clear(out, modes.charsets);
    if !modes.autowrap {
        out.push_str("\x1b[?7h");
    }
}

/// Moves to `row` (1-based) and column `col` (0-based); a pending wrap prints its cell.
fn move_to(out: &mut String, current: &mut CellAttrs, row: u32, col: u16, wrap: Option<&WrapCell>) {
    match wrap {
        Some(cell) => {
            let _ = write!(out, "\x1b[{row};{}H", u32::from(cell.col) + 1);
            set_attrs(out, current, cell.attrs);
            out.push_str(&cell.contents);
        }
        None => {
            let _ = write!(out, "\x1b[{row};{}H", u32::from(col) + 1);
        }
    }
}

/// Whether an alternate screen's saved cursor differs from a fresh xterm.js buffer's.
pub(super) fn needs_saved(position: (u16, u16), modes: SavedState) -> bool {
    position != (0, 0) || modes != SavedState::default()
}

/// State kept on the inactive alternate screen (its saved cursor, when [`needs_saved`], and
/// kitty stack), written by switching to it and back; the final cursor position is written
/// afterwards.
pub(super) fn write_inactive_alternate(
    out: &mut String,
    saved: Option<(u16, u16)>,
    modes: SavedState,
    kitty: Option<&Vec<u16>>,
    charsets: &mut CharsetWriter,
) {
    let kitty = kitty.filter(|stack| !stack.is_empty());
    if saved.is_none() && kitty.is_none() {
        return;
    }
    out.push_str("\x1b[?47h");
    if let Some(saved) = saved {
        write_saved(out, saved, modes, charsets);
    }
    write_kitty(out, kitty);
    out.push_str("\x1b[?47l");
}

pub(super) fn write_kitty(out: &mut String, stack: Option<&Vec<u16>>) {
    for flags in stack.into_iter().flatten() {
        let _ = write!(out, "\x1b[>{flags}u");
    }
}

/// Custom tab stops of screen `index`, written while that screen is active.
pub(super) fn write_tab_stops(out: &mut String, tracker: &Tracker, index: usize) {
    if let Some(stops) = tracker.custom_tab_stops(index) {
        out.push_str("\x1b[3g");
        for col in stops {
            let _ = write!(out, "\x1b[{}G\x1bH", u32::from(col) + 1);
        }
    }
}

pub(super) fn write_active(
    out: &mut String,
    active: &ActiveState<'_>,
    tracker: &Tracker,
    cols: u16,
    charsets: &mut CharsetWriter,
) {
    write_tab_stops(out, tracker, usize::from(tracker.alt_active));
    let region = active.buffer.region();
    if let Some((top, bottom)) = region {
        let _ = write!(out, "\x1b[{};{}r", top + 1, bottom + 1);
    }
    let top = match (active.origin, region) {
        (true, Some((top, _))) => top,
        _ => 0,
    };
    if active.origin {
        out.push_str("\x1b[?6h");
    }
    let row = u32::from(active.cursor.0.saturating_sub(top)) + 1;
    let mut current = CellAttrs::default();
    out.push_str("\x1b[m");
    let col = active.cursor.1.min(cols - 1);
    let wrap = wrap_cell(active.buffer, active.cursor, cols);
    move_to(out, &mut current, row, col, wrap.as_ref());
    if active.cursor.1 > cols {
        // The cursor is one further after a mark that joined nothing (it draws nothing here).
        out.push_str("\x1b[m\u{301}");
        current = CellAttrs::default();
    }
    if current != active.attrs {
        out.push_str("\x1b[m");
        current = CellAttrs::default();
        set_attrs(out, &mut current, active.attrs);
    }
    // Attributes the grid does not store but xterm.js applies to the text that follows.
    let extras = extras_codes(tracker.unsupported);
    if !extras.is_empty() {
        let _ = write!(out, "\x1b[{}m", extras.join(";"));
    }
    // Always explicit: xterm.js RIS does not reset cursor visibility.
    out.push_str(if active.modes.hide_cursor {
        "\x1b[?25l"
    } else {
        "\x1b[?25h"
    });
    if let Some(style) = active.modes.cursor_style {
        let _ = write!(out, "\x1b[{style} q");
    }
    write_input_modes(out, active.modes, tracker);
    charsets.apply(out, tracker.charsets);
}

fn write_input_modes(out: &mut String, modes: InputModes, tracker: &Tracker) {
    let mouse_mode = match modes.mouse_mode {
        MouseMode::None => None,
        MouseMode::Press => Some(9),
        MouseMode::PressRelease => Some(1000),
        MouseMode::ButtonMotion => Some(1002),
        MouseMode::AnyMotion => Some(1003),
    };
    let mouse_encoding = match modes.mouse_encoding {
        MouseEncoding::Default => None,
        MouseEncoding::Utf8 => Some(1005),
        MouseEncoding::Sgr => Some(1006),
    };
    for (on, sequence) in [
        (modes.application_cursor, "\x1b[?1h"),
        (modes.application_keypad, "\x1b="),
        (modes.bracketed_paste, "\x1b[?2004h"),
        (tracker.focus, "\x1b[?1004h"),
        (tracker.insert, "\x1b[4h"),
        (!tracker.autowrap, "\x1b[?7l"),
        (tracker.reverse_wrap, "\x1b[?45h"),
        (tracker.sync_output, "\x1b[?2026h"),
        (tracker.reverse_video, "\x1b[?5h"),
    ] {
        if on {
            out.push_str(sequence);
        }
    }
    for mode in [mouse_mode, mouse_encoding].into_iter().flatten() {
        let _ = write!(out, "\x1b[?{mode}h");
    }
    if let Some(link) = tracker
        .link
        .as_deref()
        .and_then(|link| std::str::from_utf8(link).ok())
    {
        let _ = write!(out, "\x1b]8;{link}\x1b\\");
    }
}
