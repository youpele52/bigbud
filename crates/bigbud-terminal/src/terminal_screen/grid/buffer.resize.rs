//! Resizing, as xterm.js `Buffer.resize` does it before it reflows. Visible lines are cut at a
//! narrower width instead of reflowed; the model reports those rows (`ReflowAfterWidthChange`).

use super::buffer::Buffer;
use super::row::Row;

impl Buffer {
    pub(super) fn resize(&mut self, cols: u16, rows: u16) {
        if !self.lines.is_empty() {
            let pulled = if rows > self.rows {
                self.add_rows(rows)
            } else {
                self.remove_rows(rows);
                0
            };
            while self.lines.len() > self.history_cap + usize::from(rows) {
                self.lines.pop_front();
                self.discarded = self.discarded.saturating_add(1);
                self.base = self.base.saturating_sub(1);
                self.saved_y = self.saved_y.saturating_sub(1);
            }
            self.x = self.x.min(cols - 1);
            self.y = (self.y.min(rows - 1) + pulled).min(rows - 1);
            self.saved_x = self.saved_x.min(cols - 1);
            if cols != self.cols {
                self.lines.iter_mut().for_each(|row| row.continued = false);
            }
            // History keeps its full text, so widening the terminal again brings it back.
            self.lines
                .iter_mut()
                .skip(self.base)
                .for_each(|row| row.cut(cols));
        }
        (self.cols, self.rows) = (cols, rows);
        self.reset_margins();
    }

    /// Takes lines back from history only when nothing is below the cursor. Returns how many.
    fn add_rows(&mut self, rows: u16) -> u16 {
        let mut pulled = 0;
        for _ in self.rows..rows {
            let cursor_end = self.base + usize::from(self.y) + usize::from(pulled) + 1;
            if self.base > 0 && self.lines.len() <= cursor_end {
                self.base -= 1;
                pulled += 1;
            } else {
                self.lines.push_back(Row::default());
            }
        }
        pulled
    }

    /// Drops lines below the cursor first, then moves the top ones into history.
    fn remove_rows(&mut self, rows: u16) {
        for _ in rows..self.rows {
            if self.lines.len() > self.base + usize::from(self.y) + 1 {
                self.lines.pop_back();
            } else {
                self.base += 1;
            }
        }
    }
}
