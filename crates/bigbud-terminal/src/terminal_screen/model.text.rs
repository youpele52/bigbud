//! Printable text and the C0 controls inside it. ASCII runs go to the grid as blocks; other
//! text goes one character at a time, because it may be wide or join the previous character.

use super::feed::Feeder;

fn is_printable_ascii(byte: u8) -> bool {
    matches!(byte, 0x20..=0x7e)
}

impl Feeder<'_> {
    pub(super) fn text(&mut self, raw: &[u8]) {
        let mut rest = raw;
        while let Some(&lead) = rest.first() {
            let same_kind = |byte: u8| match lead {
                0x20..=0x7e => is_printable_ascii(byte),
                0x80.. => byte >= 0x80,
                _ => false,
            };
            let length = rest
                .iter()
                .position(|byte| !same_kind(*byte))
                .unwrap_or(rest.len())
                .max(1);
            let (run, tail) = rest.split_at(length);
            rest = tail;
            match lead {
                0x20..=0x7e => self.ascii(run),
                0x80.. => {
                    // xterm.js's decoder drops invalid bytes.
                    for chunk in run.utf8_chunks() {
                        chunk
                            .valid()
                            .chars()
                            .for_each(|symbol| self.screen.print(symbol));
                    }
                }
                // DEL is ignored and does not end a joined character.
                0x7f => {}
                control => self.control(control),
            }
        }
    }

    /// Translated through the active character set first, when it is not ASCII.
    fn ascii(&mut self, run: &[u8]) {
        match self.tracker.translation() {
            None => self.screen.print_ascii(run),
            Some(charset) => {
                for byte in run {
                    let symbol = charset.map(*byte).unwrap_or(char::from(*byte));
                    self.screen.print(symbol);
                }
            }
        }
    }

    fn control(&mut self, control: u8) {
        match control {
            0x08 => self.screen.backspace(),
            0x09 => self.tab(1),
            0x0a..=0x0c => self.screen.line_feed(),
            0x0d => self.screen.carriage_return(),
            _ => {}
        }
        self.screen.break_join();
    }

    /// TAB, or CHT with `count`. Does nothing while a wrap is pending.
    pub(super) fn tab(&mut self, count: u16) {
        let (cols, _) = self.screen.size();
        let (_, col) = self.screen.cursor();
        if col < cols {
            let target = self.tracker.next_tab_stop(col, cols, count);
            self.screen.set_column(target);
        }
    }

    /// CBT: back `count` tab stops (nothing while a wrap is pending).
    pub(super) fn back_tab(&mut self, count: u16) {
        let (cols, _) = self.screen.size();
        let (_, col) = self.screen.cursor();
        if col < cols {
            let target = self.tracker.previous_tab_stop(col, count);
            self.screen.set_column(target);
        }
    }
}
