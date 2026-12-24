//! Character widths and joining as the app applies them: xterm.js's Unicode 11 widths, plus
//! `packages/shared/src/terminalUnicodeProvider.ts`, which draws a ZWJ emoji sequence as one
//! character. A newer Unicode table would move the cursor differently from the app.

use super::width_table::{WIDE, ZERO};
use std::cmp::Ordering;

const ZERO_WIDTH_JOINER: char = '\u{200d}';

fn within(ranges: &[(u32, u32)], code: u32) -> bool {
    ranges
        .binary_search_by(|(low, high)| {
            if *high < code {
                Ordering::Less
            } else if *low > code {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        })
        .is_ok()
}

pub(super) fn width(symbol: char) -> u16 {
    match u32::from(symbol) {
        // Latin text, box drawing and blocks, and CJK ideographs skip the search.
        0x20..=0x7e | 0xa0..=0x2ff | 0x2500..=0x25fc => 1,
        0x4e00..=0x9fff => 2,
        code if within(WIDE, code) => 2,
        code if within(ZERO, code) => 0,
        _ => 1,
    }
}

/// What the last printed character lets the next one do (`precedingJoinState`). Any control
/// character or escape sequence clears it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct JoinState {
    pub(super) width: u16,
    after_joiner: bool,
}

impl JoinState {
    /// After ordinary narrow text.
    pub(super) const NARROW: Self = Self {
        width: 1,
        after_joiner: false,
    };

    pub(super) fn joins_anything(self) -> bool {
        self.after_joiner && self.width > 0
    }

    /// The width `symbol` takes, whether it joins the previous cell, and the next state.
    pub(super) fn advance(self, symbol: char) -> (u16, bool, Self) {
        let own = width(symbol);
        let joiner = symbol == ZERO_WIDTH_JOINER;
        let joins = self.width > 0 && (own == 0 || self.after_joiner);
        let width = if joins { self.width } else { own };
        let next = Self {
            width,
            after_joiner: joiner && joins,
        };
        (width, joins, next)
    }
}
