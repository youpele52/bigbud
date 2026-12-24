//! Cursor movement, erasing, and line and character editing, following xterm.js
//! `InputHandler`. Counts and positions arrive with their defaults applied (never zero).

use super::cell::Cell;
use super::screen::{InputModes, Screen};

impl Screen {
    /// `_restrictCursor`: a pending wrap becomes the last column.
    fn restrict(&mut self) {
        self.place(i32::from(self.active().x), i32::from(self.active().y));
    }

    /// Erasing keeps a pending wrap, but not the step past it that a lone mark takes.
    fn keep_pending_wrap(&mut self) {
        let buffer = self.active_mut();
        buffer.x = buffer.x.min(buffer.cols);
    }

    fn place(&mut self, x: i32, y: i32) {
        let origin = self.origin;
        let buffer = self.active_mut();
        let (low, high) = if origin {
            (buffer.top, buffer.bottom)
        } else {
            (0, buffer.rows - 1)
        };
        let clamp = |value: i32, low: u16, high: u16| {
            u16::try_from(value.clamp(i32::from(low), i32::from(high))).unwrap_or(low)
        };
        buffer.x = clamp(x, 0, buffer.cols - 1);
        buffer.y = clamp(y, low, high);
    }

    /// `_setCursor`, 0-based. In origin mode rows count from the top margin.
    pub(crate) fn move_to(&mut self, row: u16, col: u16) {
        let top = if self.origin { self.active().top } else { 0 };
        self.place(i32::from(col), i32::from(row) + i32::from(top));
    }

    /// `_moveCursor`. xterm.js adds the origin offset here as well.
    fn move_by(&mut self, rows: i32, cols: i32) {
        self.restrict();
        let buffer = self.active();
        let top = if self.origin { buffer.top } else { 0 };
        let (x, y) = (i32::from(buffer.x), i32::from(buffer.y));
        self.place(x + cols, y + rows + i32::from(top));
    }

    pub(crate) fn move_to_column(&mut self, col: u16) {
        self.move_to(self.active().y, col);
    }

    pub(crate) fn move_to_row(&mut self, row: u16) {
        self.move_to(row, self.active().x);
    }

    /// Tabs keep the row even in origin mode.
    pub(crate) fn set_column(&mut self, col: u16) {
        self.active_mut().x = col;
    }

    /// Stops at the top margin when the cursor starts inside or below it.
    pub(crate) fn move_up(&mut self, count: u16) {
        let buffer = self.active();
        let room = buffer.y.checked_sub(buffer.top);
        self.move_by(-i32::from(room.map_or(count, |room| room.min(count))), 0);
    }

    pub(crate) fn move_down(&mut self, count: u16) {
        let buffer = self.active();
        let room = buffer.bottom.checked_sub(buffer.y);
        self.move_by(i32::from(room.map_or(count, |room| room.min(count))), 0);
    }

    /// VPR ignores the margins.
    pub(crate) fn move_rows(&mut self, count: u16) {
        self.move_by(i32::from(count), 0);
    }

    pub(crate) fn move_right(&mut self, count: u16) {
        self.move_by(0, i32::from(count));
    }

    pub(crate) fn move_left(&mut self, count: u16) {
        self.move_by(0, -i32::from(count));
    }

    pub(crate) fn backspace(&mut self) {
        self.restrict();
        let buffer = self.active_mut();
        buffer.x = buffer.x.saturating_sub(1);
    }

    pub(crate) fn carriage_return(&mut self) {
        self.active_mut().x = 0;
    }

    /// LF, VT and FF.
    pub(crate) fn line_feed(&mut self) {
        let fill = self.template.erased();
        let buffer = self.active_mut();
        if buffer.y == buffer.bottom {
            buffer.scroll(fill, false);
        } else if buffer.y + 1 < buffer.rows {
            buffer.y += 1;
            if let Some(row) = buffer.line_mut(buffer.y) {
                row.continued = false;
            }
        }
        buffer.x = buffer.x.min(buffer.cols - 1);
    }

    /// IND.
    pub(crate) fn index(&mut self) {
        self.restrict();
        let fill = self.template.erased();
        let buffer = self.active_mut();
        if buffer.y == buffer.bottom {
            buffer.scroll(fill, false);
        } else {
            buffer.y = (buffer.y + 1).min(buffer.rows - 1);
        }
        self.restrict();
    }

    /// RI.
    pub(crate) fn reverse_index(&mut self) {
        self.restrict();
        let fill = self.template.erased();
        let buffer = self.active_mut();
        if buffer.y == buffer.top {
            buffer.shift_line(buffer.bottom, buffer.top, fill);
        } else {
            buffer.y = buffer.y.saturating_sub(1);
            self.restrict();
        }
    }

    /// DECSTBM, 0-based and inclusive.
    pub(crate) fn set_margins(&mut self, top: u16, bottom: u16) {
        let buffer = self.active_mut();
        (buffer.top, buffer.bottom) = (top, bottom);
        self.move_to(0, 0);
    }

    pub(crate) fn set_origin(&mut self, on: bool) {
        self.origin = on;
        self.move_to(0, 0);
    }

    pub(crate) fn save_cursor(&mut self) {
        self.active_mut().save_cursor();
    }

    /// DECRC's position; the caller restores the attributes and modes first.
    pub(crate) fn restore_cursor(&mut self) {
        let (row, col) = self.active().saved_position();
        self.place(i32::from(col), i32::from(row));
    }

    /// DECSTR's part of the grid.
    pub(crate) fn soft_reset(&mut self) {
        self.template = Cell::EMPTY;
        self.origin = false;
        self.modes = InputModes {
            mouse_mode: self.modes.mouse_mode,
            mouse_encoding: self.modes.mouse_encoding,
            ..InputModes::default()
        };
        let buffer = self.active_mut();
        buffer.reset_margins();
        (buffer.saved_x, buffer.saved_y) = (0, buffer.base);
    }

    fn erase_cells(&mut self, y: u16, start: u16, end: u16) {
        let fill = self.template.erased();
        let buffer = self.active_mut();
        let cols = buffer.cols;
        if let Some(row) = buffer.line_mut(y) {
            row.replace(start, end, fill, cols);
        }
    }

    fn erase_rows(&mut self, rows: std::ops::Range<u16>) {
        let fill = self.template.erased();
        let buffer = self.active_mut();
        let cols = buffer.cols;
        for y in rows {
            if let Some(row) = buffer.line_mut(y) {
                row.reset(cols, fill);
            }
        }
    }

    fn unlink(&mut self, y: u16) {
        if let Some(row) = self.active_mut().line_mut(y) {
            row.continued = false;
        }
    }

    /// ED 0 to 2 (ED 3 is [`Self::clear_history`]).
    pub(crate) fn erase_display(&mut self, mode: u16) {
        self.keep_pending_wrap();
        let (y, x) = self.cursor();
        let (cols, rows) = self.size();
        match mode {
            0 => {
                self.erase_cells(y, x, cols);
                if x == 0 {
                    self.unlink(y);
                }
                self.erase_rows(y + 1..rows);
            }
            1 => {
                self.erase_cells(y, 0, x + 1);
                self.unlink(y);
                if x + 1 >= cols {
                    self.unlink(y + 1);
                }
                self.erase_rows(0..y);
            }
            2 => self.erase_rows(0..rows),
            _ => {}
        }
    }

    pub(crate) fn clear_history(&mut self) {
        self.keep_pending_wrap();
        self.active_mut().clear_history();
    }

    /// EL.
    pub(crate) fn erase_line(&mut self, mode: u16) {
        self.keep_pending_wrap();
        let (y, x) = self.cursor();
        let cols = self.active().cols;
        match mode {
            0 => {
                self.erase_cells(y, x, cols);
                if x == 0 {
                    self.unlink(y);
                }
            }
            1 => self.erase_cells(y, 0, x + 1),
            2 => self.erase_rows(y..y + 1),
            _ => {}
        }
    }

    /// ECH.
    pub(crate) fn erase_chars(&mut self, count: u16) {
        self.restrict();
        let (y, x) = self.cursor();
        self.erase_cells(y, x, x.saturating_add(count));
    }

    /// ICH.
    pub(crate) fn insert_chars(&mut self, count: u16) {
        self.restrict();
        let fill = self.template.erased();
        let buffer = self.active_mut();
        let (x, y, cols) = (buffer.x, buffer.y, buffer.cols);
        let orphaned = buffer
            .line_mut(y)
            .is_some_and(|row| row.insert(x, count, fill, cols));
        if orphaned {
            self.note_unrestorable();
        }
    }

    /// DCH.
    pub(crate) fn delete_chars(&mut self, count: u16) {
        self.restrict();
        let fill = self.template.erased();
        let buffer = self.active_mut();
        let (x, y, cols) = (buffer.x, buffer.y, buffer.cols);
        if let Some(row) = buffer.line_mut(y) {
            row.delete(x, count, fill, cols);
        }
    }

    /// IL (`down`) or DL: only inside the margins, where the cursor then moves to column 0.
    pub(crate) fn shift_lines_at_cursor(&mut self, count: u16, down: bool) {
        self.restrict();
        let fill = self.template.erased();
        let buffer = self.active_mut();
        let (y, bottom) = (buffer.y, buffer.bottom);
        if !(buffer.top..=bottom).contains(&y) {
            return;
        }
        for _ in 0..count.min(bottom - y + 1) {
            if down {
                buffer.shift_line(bottom, y, fill);
            } else {
                buffer.shift_line(y, bottom, fill);
            }
        }
        buffer.x = 0;
    }

    /// SU: xterm.js discards the lines instead of moving them into history.
    pub(crate) fn scroll_up(&mut self, count: u16) {
        let fill = self.template.erased();
        let buffer = self.active_mut();
        for _ in 0..count.min(buffer.bottom - buffer.top + 1) {
            buffer.shift_line(buffer.top, buffer.bottom, fill);
        }
    }

    /// SD: xterm.js does not use the background colour here.
    pub(crate) fn scroll_down(&mut self, count: u16) {
        let buffer = self.active_mut();
        for _ in 0..count.min(buffer.bottom - buffer.top + 1) {
            buffer.shift_line(buffer.bottom, buffer.top, Cell::EMPTY);
        }
    }

    /// DECALN: fills the screen with `E` in the current attributes.
    pub(crate) fn alignment_pattern(&mut self) {
        self.move_to(0, 0);
        let cell = self.template.with_symbol('E');
        let buffer = self.active_mut();
        let cols = buffer.cols;
        for y in buffer.y..buffer.rows {
            if let Some(row) = buffer.line_mut(y) {
                row.reset(cols, cell);
            }
        }
        self.move_to(0, 0);
    }
}
