//! SGR, as xterm.js `charAttributes` applies it. The grid stores the colours, bold, dim, italic,
//! underline and inverse. xterm.js also renders blink, invisible, strikethrough, overline, and
//! underline styles and colours. Those are tracked here as "unsupported" so affected rows are
//! reported through `fidelity`. xterm.js keeps the underline style outside what DECSC saves,
//! so after DECRC it can disagree with the restored underline flag; until SGR sets both again
//! the rows are reported too (`STALE_UNDERLINE`).

use super::super::grid::{CellAttrs, Color};
use super::super::scanner::{MAX_PARAMS, Params};
use super::Tracker;

const BLINK: u8 = 1;
const INVISIBLE: u8 = 1 << 1;
const STRIKE: u8 = 1 << 2;
const OVERLINE: u8 = 1 << 3;
const UNDERLINE_STYLE: u8 = 1 << 4;
const UNDERLINE_COLOR: u8 = 1 << 5;
/// The underline style xterm.js kept across DECRC disagrees with the restored underline: it
/// renders, or hides, underlines that the grid does not (`AttributeData.isUnderline`).
pub(crate) const STALE_UNDERLINE: u8 = 1 << 6;

/// Applies one SGR (`CSI … m` without private marker or intermediates).
pub(crate) fn apply_sgr(params: &Params, attrs: &mut CellAttrs, tracker: &mut Tracker) {
    // At most 32 groups (`vte`'s parameter limit), kept on the stack: SGR is the hottest path.
    let mut storage: [&[u16]; MAX_PARAMS] = [&[]; MAX_PARAMS];
    let mut count = 0;
    for (slot, group) in storage.iter_mut().zip(params.groups()) {
        *slot = group;
        count += 1;
    }
    let groups = storage.get(..count).unwrap_or_default();
    let mut index = 0;
    while let Some(group) = groups.get(index) {
        index += 1;
        let code = group.first().copied().unwrap_or(0);
        match code {
            0 => {
                *attrs = CellAttrs::default();
                tracker.unsupported = 0;
                tracker.underline_style = false;
            }
            1 => attrs.bold = true,
            2 => attrs.dim = true,
            3 => attrs.italic = true,
            4 => underline(attrs, tracker, group.get(1).copied().unwrap_or(1)),
            5 => tracker.unsupported |= BLINK,
            7 => attrs.inverse = true,
            8 => tracker.unsupported |= INVISIBLE,
            9 => tracker.unsupported |= STRIKE,
            21 => underline(attrs, tracker, 2),
            22 => (attrs.bold, attrs.dim) = (false, false),
            23 => attrs.italic = false,
            24 => underline(attrs, tracker, 0),
            25 => tracker.unsupported &= !BLINK,
            27 => attrs.inverse = false,
            28 => tracker.unsupported &= !INVISIBLE,
            29 => tracker.unsupported &= !STRIKE,
            30..=37 => attrs.fg = indexed(code - 30),
            39 => attrs.fg = Color::Default,
            40..=47 => attrs.bg = indexed(code - 40),
            49 => attrs.bg = Color::Default,
            90..=97 => attrs.fg = indexed(code - 90 + 8),
            100..=107 => attrs.bg = indexed(code - 100 + 8),
            38 | 48 | 58 => {
                let (color, used) = extended_color(groups.get(index - 1..).unwrap_or_default());
                index += used;
                match (code, color) {
                    (38, Some(color)) => attrs.fg = color,
                    (48, Some(color)) => attrs.bg = color,
                    (58, Some(_)) => tracker.unsupported |= UNDERLINE_COLOR,
                    _ => {}
                }
            }
            53 => tracker.unsupported |= OVERLINE,
            55 => tracker.unsupported &= !OVERLINE,
            59 => tracker.unsupported &= !UNDERLINE_COLOR,
            // kitty's separate resets, on by default in xterm.js.
            221 => attrs.bold = false,
            222 => attrs.dim = false,
            _ => {}
        }
    }
}

/// `_processUnderline`: 0 is none, 1 single; the other styles are not stored.
fn underline(attrs: &mut CellAttrs, tracker: &mut Tracker, style: u16) {
    let style = if style > 5 { 1 } else { style };
    attrs.underline = style != 0;
    tracker.underline_style = style != 0;
    tracker.unsupported &= !(UNDERLINE_STYLE | STALE_UNDERLINE);
    if style > 1 {
        tracker.unsupported |= UNDERLINE_STYLE;
    }
}

/// xterm.js keeps the low byte of every colour component.
fn low_byte(value: u16) -> u8 {
    value.to_be_bytes()[1]
}

fn indexed(index: u16) -> Color {
    Color::Idx(low_byte(index))
}

/// `_extractColor`: the colour starting at `groups[0]` (38, 48 or 58) in either the semicolon
/// or the colon form, and how many further groups it used.
fn extended_color(groups: &[&[u16]]) -> (Option<Color>, usize) {
    // Code, mode, colour space, then up to three components.
    let mut slots = [0u16; 6];
    let mut shift = 0;
    let mut used = 0;
    let mut store = |at: usize, value: u16| {
        if let Some(slot) = slots.get_mut(at) {
            *slot = value;
        }
    };
    let mut mode = 0;
    while let Some((value, rest)) = groups.get(used).and_then(|group| group.split_first()) {
        store(used + shift, *value);
        if used + shift == 1 {
            mode = *value;
        }
        if !rest.is_empty() {
            for (offset, sub) in rest.iter().enumerate() {
                if mode == 5 {
                    shift = 1;
                }
                let at = used + offset + 1 + shift;
                store(at, *sub);
                if at == 1 {
                    mode = *sub;
                }
            }
            break;
        }
        if (mode == 5 && used + shift >= 2) || (mode == 2 && used + shift >= 5) {
            break;
        }
        if mode != 0 {
            shift = 1;
        }
        used += 1;
        if used >= groups.len() || used + shift >= 6 {
            break;
        }
    }
    let [_, mode, _, first, second, third] = slots;
    let color = match mode {
        2 => Some(Color::Rgb(
            low_byte(first),
            low_byte(second),
            low_byte(third),
        )),
        5 => Some(indexed(first)),
        _ => None,
    };
    (color, used)
}

/// SGR codes that re-create the tracked attributes whose exact form is known (underline
/// style and colour are not kept, and stay covered by the exclusion marks).
pub(crate) fn extras_codes(unsupported: u8) -> Vec<&'static str> {
    [
        (BLINK, "5"),
        (INVISIBLE, "8"),
        (STRIKE, "9"),
        (OVERLINE, "53"),
    ]
    .into_iter()
    .filter(|(bit, _)| unsupported & bit != 0)
    .map(|(_, code)| code)
    .collect()
}
