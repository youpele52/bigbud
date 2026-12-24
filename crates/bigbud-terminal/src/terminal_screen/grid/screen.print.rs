//! Printing, following xterm.js `InputHandler.print`. Autowrap is always on and insert mode
//! always off here; rows written otherwise are reported (`UnsupportedModes`).

use super::cell::Cell;
use super::screen::Screen;
use super::width::JoinState;

const SOFT_HYPHEN: char = '\u{ad}';
const BYTE_ORDER_MARK: char = '\u{feff}';

impl Screen {
    /// Printable ASCII only (`0x20..=0x7e`), in the default character set.
    pub(crate) fn print_ascii(&mut self, mut text: &[u8]) {
        if self.join.joins_anything()
            && let Some((first, rest)) = text.split_first()
        {
            self.print(char::from(*first));
            text = rest;
        }
        if text.is_empty() {
            return;
        }
        self.split_wide_before_cursor();
        let template = self.template;
        while !text.is_empty() {
            let cols = self.active().cols;
            if self.active().x >= cols {
                self.wrap();
            }
            let buffer = self.active_mut();
            let col = buffer.x;
            let room = usize::from(cols - col).min(text.len());
            let (run, rest) = text.split_at(room);
            text = rest;
            if let Some(row) = buffer.line_mut(buffer.y) {
                row.write_ascii(col, run, template, cols);
            }
            buffer.x = col.saturating_add(u16::try_from(room).unwrap_or(u16::MAX));
        }
        self.join = JoinState::NARROW;
        self.repair_after_cursor();
    }

    pub(crate) fn print(&mut self, symbol: char) {
        // xterm.js ignores soft hyphens and byte order marks; C1 controls are not text.
        if matches!(symbol, SOFT_HYPHEN | BYTE_ORDER_MARK | '\u{7f}'..='\u{9f}') {
            return;
        }
        let (width, joins, next) = self.join.advance(symbol);
        self.join = next;
        let cols = self.active().cols;
        if width > cols {
            // Nothing was printed, so there is nothing to join either.
            self.break_join();
            return;
        }
        if joins && self.active().x > 0 {
            let buffer = self.active_mut();
            let last = buffer.x - 1;
            if let Some(row) = buffer.line_mut(buffer.y) {
                let lead = if row.cell(last).is_spacer() {
                    last.saturating_sub(1)
                } else {
                    last
                };
                row.join(lead, symbol);
            }
            return;
        }
        // Before any wrap, so a half-covered character goes even when nothing is printed over it.
        self.split_wide_before_cursor();
        let col = self.active().x;
        if col + width > cols {
            if col < cols {
                // A wide character does not fit: the last column is left empty.
                let empty = self.empty_with_attrs();
                self.set_cell(col, empty);
            }
            self.wrap();
        }
        let col = self.active().x;
        if col >= cols {
            // A lone mark during a pending wrap draws nothing but moves the cursor once more,
            // so a second one wraps.
            self.active_mut().x = cols.saturating_add(1);
            return;
        }
        let cell = self.template.with_symbol(symbol);
        match width {
            // A mark that joins nothing takes a zero-width cell of its own.
            0 => self.set_cell(col, cell.into_spacer()),
            1 => self.set_cell(col, cell),
            _ => {
                self.set_cell(col, cell.into_wide());
                self.set_cell(col + 1, self.template.into_spacer());
            }
        }
        self.active_mut().x = col + width.max(1);
        self.repair_after_cursor();
    }

    /// REP: repeats the character printed just before, unless a control came in between.
    pub(crate) fn repeat(&mut self, count: u16) {
        let width = self.join.width;
        let buffer = self.active();
        let Some(col) = buffer.x.checked_sub(width).filter(|_| width > 0) else {
            return;
        };
        let mut text = String::new();
        if let Some(row) = buffer.line(buffer.y) {
            row.push_text(col, &mut text);
        }
        // The repeats cannot show more than the lines that are kept.
        let kept = buffer.lines.len().saturating_add(buffer.history_cap);
        let limit = kept.saturating_mul(usize::from(buffer.cols));
        for _ in 0..usize::from(count).min(limit) {
            text.chars().for_each(|symbol| self.print(symbol));
        }
    }

    fn set_cell(&mut self, col: u16, cell: Cell) {
        let buffer = self.active_mut();
        let cols = buffer.cols;
        if let Some(row) = buffer.line_mut(buffer.y) {
            row.set(col, cell, cols);
        }
    }

    /// Autowrap: the next line continues this one.
    fn wrap(&mut self) {
        let fill = self.template.erased();
        let buffer = self.active_mut();
        buffer.x = 0;
        if buffer.y == buffer.bottom {
            buffer.scroll(fill, true);
            return;
        }
        buffer.y = (buffer.y + 1).min(buffer.rows - 1);
        if let Some(row) = buffer.line_mut(buffer.y) {
            row.continued = true;
        }
    }

    /// xterm.js's empty cell with the current attributes. With an underline or inverse it is
    /// visible, and only a space comes close to it, so its rows are reported.
    fn empty_with_attrs(&mut self) -> Cell {
        if self.template.shows_when_empty() {
            self.note_unrestorable();
            self.template.with_symbol(' ')
        } else {
            self.template.erased()
        }
    }

    /// Printing over the second half of a wide character empties its first half.
    fn split_wide_before_cursor(&mut self) {
        let buffer = self.active();
        let Some(before) = buffer.x.checked_sub(1) else {
            return;
        };
        if buffer
            .line(buffer.y)
            .is_some_and(|row| row.cell(before).is_wide())
        {
            let empty = self.empty_with_attrs();
            self.set_cell(before, empty);
        }
    }

    /// Printing over the first half of a wide character empties its second half.
    fn repair_after_cursor(&mut self) {
        let buffer = self.active();
        let after = buffer.x;
        if after < buffer.cols
            && buffer.line(buffer.y).is_some_and(|row| {
                let cell = row.cell(after);
                cell.is_spacer() && !cell.has_contents()
            })
        {
            let empty = self.empty_with_attrs();
            self.set_cell(after, empty);
        }
    }
}
