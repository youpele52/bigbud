//! One screen's lines, history, cursor and margins (xterm.js `Buffer` and `BufferService.scroll`).

use super::cell::Cell;
use super::row::Row;
use std::collections::VecDeque;

/// Either screen. The alternate screen has no history and holds no lines while inactive.
#[derive(Clone, Debug)]
pub(crate) struct Buffer {
    /// History, oldest first, followed by the visible lines.
    pub(super) lines: VecDeque<Row>,
    /// History length (xterm.js `ybase`).
    pub(super) base: usize,
    pub(super) history_cap: usize,
    pub(super) cols: u16,
    pub(super) rows: u16,
    /// Cursor column; `cols` while a wrap is pending, or one more after a mark that joined
    /// nothing there.
    pub(super) x: u16,
    pub(super) y: u16,
    /// Scroll margins, inclusive.
    pub(super) top: u16,
    pub(super) bottom: u16,
    pub(super) saved_x: u16,
    /// Counted from the oldest history line, like xterm.js.
    pub(super) saved_y: usize,
    /// Lines dropped from the front so far, which keeps absolute line numbers stable.
    pub(super) discarded: u64,
}

impl Buffer {
    /// A screen without lines (the inactive alternate screen).
    pub(super) fn empty(cols: u16, rows: u16) -> Self {
        Self {
            lines: VecDeque::new(),
            base: 0,
            history_cap: 0,
            cols,
            rows,
            x: 0,
            y: 0,
            top: 0,
            bottom: rows.saturating_sub(1),
            saved_x: 0,
            saved_y: 0,
            discarded: 0,
        }
    }

    pub(super) fn with_history(cols: u16, rows: u16, history_cap: usize) -> Self {
        let mut buffer = Self {
            history_cap,
            ..Self::empty(cols, rows)
        };
        buffer.show_blank(Cell::EMPTY);
        buffer
    }

    pub(super) fn show_blank(&mut self, fill: Cell) {
        self.lines.clear();
        self.base = 0;
        for _ in 0..self.rows {
            let mut row = Row::default();
            row.reset(self.cols, fill);
            self.lines.push_back(row);
        }
    }

    /// Frees the lines and resets the margins; the saved cursor stays, as in xterm.js.
    pub(super) fn release(&mut self) {
        self.lines = VecDeque::new();
        (self.base, self.x, self.y) = (0, 0, 0);
        self.reset_margins();
    }

    pub(super) fn reset_margins(&mut self) {
        (self.top, self.bottom) = (0, self.rows - 1);
    }

    pub(crate) fn history_len(&self) -> usize {
        self.base
    }

    /// The first visible line, counted from the first line ever printed.
    pub(crate) fn absolute_top(&self) -> u64 {
        self.discarded
            .saturating_add(u64::try_from(self.base).unwrap_or(u64::MAX))
    }

    pub(crate) fn discarded(&self) -> u64 {
        self.discarded
    }

    /// Margins, when they are not the whole screen.
    pub(crate) fn region(&self) -> Option<(u16, u16)> {
        ((self.top, self.bottom) != (0, self.rows - 1)).then_some((self.top, self.bottom))
    }

    pub(crate) fn line(&self, y: u16) -> Option<&Row> {
        self.lines.get(self.base + usize::from(y))
    }

    pub(super) fn line_mut(&mut self, y: u16) -> Option<&mut Row> {
        self.lines.get_mut(self.base + usize::from(y))
    }

    /// Every line from index `skip` (0 is the oldest), with whether the next line continues it.
    pub(crate) fn lines_from(&self, skip: usize) -> impl Iterator<Item = (&Row, bool)> {
        self.lines.iter().enumerate().skip(skip).map(|(at, row)| {
            let wrapped = self.lines.get(at + 1).is_some_and(|next| next.continued);
            (row, wrapped)
        })
    }

    /// Where DECRC would put the cursor now, before the origin mode clamp.
    pub(crate) fn saved_position(&self) -> (u16, u16) {
        let row = self.saved_y.saturating_sub(self.base);
        let row = u16::try_from(row).unwrap_or(u16::MAX).min(self.rows - 1);
        (row, self.saved_x.min(self.cols - 1))
    }

    pub(super) fn save_cursor(&mut self) {
        self.saved_x = self.x;
        self.saved_y = self.base + usize::from(self.y);
    }

    /// Scrolls the margins up by one line, into history when they start at the top.
    pub(super) fn scroll(&mut self, fill: Cell, continued: bool) {
        if self.top > 0 {
            self.shift_line(self.top, self.bottom, fill);
        } else {
            let full = self.lines.len() >= self.history_cap + usize::from(self.rows);
            let mut row = Row::default();
            if full && self.bottom + 1 == self.rows {
                row = self.lines.pop_front().unwrap_or_default();
                row.reset(self.cols, fill);
                self.lines.push_back(row);
            } else {
                row.reset(self.cols, fill);
                let at = self.base + usize::from(self.bottom) + 1;
                self.lines.insert(at, row);
                if full {
                    self.lines.pop_front();
                }
            }
            if full {
                self.discarded = self.discarded.saturating_add(1);
            } else {
                self.base += 1;
            }
        }
        if continued && let Some(row) = self.line_mut(self.bottom) {
            row.continued = true;
        }
    }

    /// Removes the visible line `from` and inserts an empty one so that it ends up at `to`.
    pub(super) fn shift_line(&mut self, from: u16, to: u16, fill: Cell) {
        let Some(mut row) = self.lines.remove(self.base + usize::from(from)) else {
            return;
        };
        row.reset(self.cols, fill);
        self.lines.insert(self.base + usize::from(to), row);
    }

    pub(super) fn clear_history(&mut self) {
        self.lines.drain(..self.base);
        self.discarded = self.absolute_top();
        self.base = 0;
    }

    pub(super) fn heap_bytes(&self) -> usize {
        self.lines.capacity() * size_of::<Row>()
            + self.lines.iter().map(Row::heap_bytes).sum::<usize>()
    }
}
