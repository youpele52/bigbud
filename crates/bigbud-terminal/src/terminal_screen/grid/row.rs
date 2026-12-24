//! One line of cells, edited like xterm.js `BufferLine`. Cells past the last written one are
//! not stored: they are empty with default attributes.

use super::cell::Cell;

/// Most bytes one cell's joined characters may hold; later ones are dropped.
const JOINED_CAP: usize = 128;
/// Cells are allocated in steps, never past the line width.
const GROWTH: usize = 32;

/// A history line may be longer than the terminal is wide, after a resize.
#[derive(Clone, Debug, Default)]
pub(crate) struct Row {
    cells: Vec<Cell>,
    /// Full text of the cells that hold more than one character, in no particular order.
    joined: Vec<(u16, String)>,
    /// This line continues the previous one (xterm.js `isWrapped`).
    pub(crate) continued: bool,
}

impl Row {
    /// The cell as a terminal `cols` wide shows it: half a wide character is blank.
    pub(crate) fn visible_cell(&self, col: u16, cols: u16) -> Cell {
        let cell = self.cell(col);
        if cell.is_wide() && col + 1 >= cols {
            return cell.erased();
        }
        cell
    }

    pub(crate) fn cell(&self, col: u16) -> Cell {
        self.cells
            .get(usize::from(col))
            .copied()
            .unwrap_or(Cell::EMPTY)
    }

    /// Every joined character of a cell that has several.
    pub(crate) fn joined_text(&self, col: u16) -> Option<&str> {
        if !self.cell(col).is_joined() {
            return None;
        }
        self.joined
            .iter()
            .find(|(at, _)| *at == col)
            .map(|(_, text)| text.as_str())
    }

    pub(crate) fn push_text(&self, col: u16, out: &mut String) {
        match self.joined_text(col) {
            Some(text) => out.push_str(text),
            None => out.push(self.cell(col).symbol()),
        }
    }

    pub(crate) fn heap_bytes(&self) -> usize {
        let joined: usize = self.joined.iter().map(|(_, text)| text.capacity()).sum();
        self.cells.capacity() * size_of::<Cell>()
            + self.joined.capacity() * size_of::<(u16, String)>()
            + joined
    }

    /// Empties the line with `fill`, keeping its allocation for reuse.
    pub(crate) fn reset(&mut self, cols: u16, fill: Cell) {
        self.cells.clear();
        self.joined.clear();
        self.continued = false;
        if fill != Cell::EMPTY {
            self.reserve(usize::from(cols), cols);
            self.cells.resize(usize::from(cols), fill);
        }
    }

    fn reserve(&mut self, len: usize, cols: u16) {
        if len > self.cells.capacity() {
            let target = len
                .next_multiple_of(GROWTH)
                .max(self.cells.capacity() * 2)
                .min(usize::from(cols).max(len));
            self.cells.reserve_exact(target - self.cells.len());
        }
    }

    fn grow(&mut self, len: usize, cols: u16) {
        if self.cells.len() < len {
            self.reserve(len, cols);
            self.cells.resize(len, Cell::EMPTY);
        }
    }

    fn forget_joined(&mut self, start: usize, end: usize) {
        if !self.joined.is_empty() {
            self.joined
                .retain(|(at, _)| !(start..end).contains(&usize::from(*at)));
        }
    }

    pub(crate) fn set(&mut self, col: u16, cell: Cell, cols: u16) {
        let at = usize::from(col);
        self.grow(at + 1, cols);
        self.forget_joined(at, at + 1);
        if let Some(slot) = self.cells.get_mut(at) {
            *slot = cell;
        }
    }

    /// Writes printable ASCII from `col`; the caller made sure that it fits.
    pub(crate) fn write_ascii(&mut self, col: u16, text: &[u8], template: Cell, cols: u16) {
        let start = usize::from(col);
        let end = start + text.len();
        self.grow(start, cols);
        self.reserve(end, cols);
        self.forget_joined(start, end);
        let cell = |byte: &u8| template.with_symbol(char::from(*byte));
        let overlap = self.cells.len().min(end) - start;
        let (over, append) = text.split_at(overlap);
        if let Some(slots) = self.cells.get_mut(start..start + overlap) {
            for (slot, byte) in slots.iter_mut().zip(over) {
                *slot = cell(byte);
            }
        }
        self.cells.extend(append.iter().map(cell));
    }

    /// Joins `symbol` to the character already in `col`.
    pub(crate) fn join(&mut self, col: u16, symbol: char) {
        let Some(cell) = self.cells.get_mut(usize::from(col)) else {
            return;
        };
        if !cell.is_joined() {
            cell.set_joined();
            self.joined.push((col, cell.symbol().to_string()));
        }
        if let Some((_, text)) = self.joined.iter_mut().find(|(at, _)| *at == col)
            && text.len() + symbol.len_utf8() <= JOINED_CAP
        {
            text.push(symbol);
        }
    }

    /// `replaceCells`: a wide character cut by either edge loses its other half too.
    pub(crate) fn replace(&mut self, start: u16, end: u16, fill: Cell, cols: u16) {
        let end = end.min(cols);
        if start > 0 && self.cell(start - 1).is_wide() {
            self.set(start - 1, fill, cols);
        }
        if end > 0 && end < cols && self.cell(end - 1).is_wide() {
            self.set(end, fill, cols);
        }
        self.fill(usize::from(start), usize::from(end), fill, cols);
    }

    fn fill(&mut self, start: usize, end: usize, fill: Cell, cols: u16) {
        if start >= end {
            return;
        }
        self.forget_joined(start, end);
        if fill == Cell::EMPTY && end >= self.cells.len() {
            self.cells.truncate(start);
            return;
        }
        self.grow(end, cols);
        if let Some(slots) = self.cells.get_mut(start..end) {
            slots.fill(fill);
        }
    }

    /// `insertCells`. Returns true when the second half of a split wide character moved right
    /// on its own: xterm.js keeps it as a zero-width cell, which is emptied here.
    pub(crate) fn insert(&mut self, col: u16, count: u16, fill: Cell, cols: u16) -> bool {
        let (at, width) = (usize::from(col), usize::from(cols));
        let count = usize::from(count).min(width.saturating_sub(at));
        if col > 0 && self.cell(col - 1).is_wide() {
            self.set(col - 1, fill, cols);
        }
        let first = self.cell(col);
        let orphan = first.is_spacer() && !first.has_contents() && at + count < width;
        if orphan {
            self.set(col, fill, cols);
        }
        if at < self.cells.len() {
            self.forget_joined(width - count, width);
            for (position, _) in &mut self.joined {
                if usize::from(*position) >= at {
                    *position = position.saturating_add(u16::try_from(count).unwrap_or(u16::MAX));
                }
            }
            let kept = (self.cells.len() + count).min(width);
            self.grow(kept, cols);
            if let Some(tail) = self.cells.get_mut(at..) {
                tail.rotate_right(count.min(tail.len()));
            }
        }
        self.fill(at, at + count, fill, cols);
        if cols > 0 && self.cell(cols - 1).is_wide() {
            self.set(cols - 1, fill, cols);
        }
        orphan
    }

    /// `deleteCells`.
    pub(crate) fn delete(&mut self, col: u16, count: u16, fill: Cell, cols: u16) {
        let (at, width) = (usize::from(col), usize::from(cols));
        let count = usize::from(count).min(width.saturating_sub(at));
        self.forget_joined(at, at + count);
        for (position, _) in &mut self.joined {
            if usize::from(*position) >= at + count {
                *position = position.saturating_sub(u16::try_from(count).unwrap_or(u16::MAX));
            }
        }
        if at < self.cells.len() {
            let end = (at + count).min(self.cells.len());
            self.cells.drain(at..end);
        }
        self.fill(width - count, width, fill, cols);
        if col > 0 && self.cell(col - 1).is_wide() {
            self.set(col - 1, fill, cols);
        }
        let first = self.cell(col);
        if first.is_spacer() && !first.has_contents() {
            self.set(col, fill, cols);
        }
    }

    /// Cuts a visible line at a new width. xterm.js reflows instead, which is reported as such.
    pub(crate) fn cut(&mut self, cols: u16) {
        if self.cells.len() > usize::from(cols) {
            self.forget_joined(usize::from(cols), usize::MAX);
            self.cells.truncate(usize::from(cols));
            self.cells.shrink_to_fit();
            if cols > 0 && self.cell(cols - 1).is_wide() {
                self.set(cols - 1, Cell::EMPTY, cols);
            }
        }
    }
}
