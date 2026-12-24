//! Row and attribute encoding. Each row starts and ends with default attributes, so the
//! serializer can drop whole scrollback rows from the front without re-encoding the rest.

use super::super::grid::{Cell, CellAttrs, Color, Row};
use std::fmt::Write as _;

const ZERO_WIDTH_JOINER: char = '\u{200d}';

/// Writes `CSI 0;…m` for `target` when it differs from the output's current attributes.
pub(crate) fn set_attrs(out: &mut String, current: &mut CellAttrs, target: CellAttrs) {
    if *current == target {
        return;
    }
    out.push_str("\x1b[0");
    for (on, code) in [
        (target.bold, ";1"),
        (target.dim, ";2"),
        (target.italic, ";3"),
        (target.underline, ";4"),
        (target.inverse, ";7"),
    ] {
        if on {
            out.push_str(code);
        }
    }
    push_color(out, target.fg, 30, 90, 38);
    push_color(out, target.bg, 40, 100, 48);
    out.push('m');
    *current = target;
}

// Dense screens change color on almost every cell. Each SGR component fits in
// one byte, so avoid the general formatting machinery for these decimal fields.
fn push_parameter(out: &mut String, value: u8) {
    out.push(';');
    if value >= 100 {
        out.push(char::from(b'0' + value / 100));
    }
    if value >= 10 {
        out.push(char::from(b'0' + value / 10 % 10));
    }
    out.push(char::from(b'0' + value % 10));
}

fn push_color(out: &mut String, color: Color, base: u8, bright: u8, extended: u8) {
    match color {
        Color::Default => {}
        Color::Idx(index @ 0..=7) => push_parameter(out, base + index),
        Color::Idx(index @ 8..=15) => push_parameter(out, bright + index - 8),
        Color::Idx(index) => {
            push_parameter(out, extended);
            out.push_str(";5");
            push_parameter(out, index);
        }
        Color::Rgb(red, green, blue) => {
            push_parameter(out, extended);
            out.push_str(";2");
            push_parameter(out, red);
            push_parameter(out, green);
            push_parameter(out, blue);
        }
    }
}

pub(crate) fn reset_attrs(out: &mut String, current: &mut CellAttrs) {
    if *current != CellAttrs::default() {
        out.push_str("\x1b[m");
        *current = CellAttrs::default();
    }
}

/// Writes one row's cells starting at column 0, leaving default attributes.
///
/// `after_wrap` means the previous row wrapped into this one: the client cursor is in the
/// pending-wrap state, so the first cell must be printed (a cursor move would cancel the
/// wrap). A wrapped row ends with a printed last cell, so the next print wraps. When that
/// first print scrolls with a background colour, xterm.js fills the new line with it (BCE),
/// so such rows erase their default-background blanks instead of skipping them.
pub(crate) fn write_row(out: &mut String, row: &Row, wrapped: bool, cols: u16, after_wrap: bool) {
    let erase_defaults = after_wrap;
    let mut attrs = CellAttrs::default();
    let mut must_print = after_wrap;
    let mut blank_run: Option<(u16, Color)> = None;
    let mut col = 0u16;
    while col < cols {
        let cell = row.visible_cell(col, cols);
        if cell.is_spacer() && !cell.has_contents() {
            col += 1;
            continue;
        }
        if !cell.has_contents() {
            let bg = cell.bg();
            let last_of_wrapped = wrapped && col + 1 == cols;
            if must_print || last_of_wrapped {
                flush_blanks(out, &mut attrs, blank_run.take(), erase_defaults);
                set_attrs(out, &mut attrs, CellAttrs::blank(bg));
                out.push(' ');
                must_print = false;
            } else {
                blank_run = match blank_run {
                    Some((length, run_bg)) if run_bg == bg => Some((length + 1, bg)),
                    other => {
                        flush_blanks(out, &mut attrs, other, erase_defaults);
                        Some((1, bg))
                    }
                };
            }
            col += 1;
            continue;
        };
        flush_blanks(out, &mut attrs, blank_run.take(), erase_defaults);
        if cell.is_spacer() {
            write_lone_mark(out, &mut attrs, cell, must_print);
            must_print = false;
            col += 1;
            continue;
        }
        set_attrs(out, &mut attrs, cell.attrs());
        match row.joined_text(col) {
            None => out.push(cell.symbol()),
            Some(text) => {
                out.push_str(text);
                if text.ends_with(ZERO_WIDTH_JOINER) {
                    // Any sequence keeps the next cell from joining this one.
                    out.push_str("\x1b[m");
                    attrs = CellAttrs::default();
                }
            }
        }
        must_print = false;
        col += if cell.is_wide() { 2 } else { 1 };
    }
    // Trailing blanks of an unwrapped row only matter when they carry a background colour
    // (or may have been filled by BCE).
    if let Some((length, bg)) = blank_run
        && (bg != Color::Default || erase_defaults)
    {
        set_attrs(out, &mut attrs, CellAttrs::blank(bg));
        let _ = write!(out, "\x1b[{length}X");
    }
    reset_attrs(out, &mut attrs);
}

/// A mark that joined nothing takes a zero-width cell in xterm.js, but only when a sequence
/// comes right before it. After a wrap, a space is printed first to move to this row.
fn write_lone_mark(out: &mut String, attrs: &mut CellAttrs, cell: Cell, after_wrap: bool) {
    if after_wrap {
        out.push_str(" \x1b[G");
    }
    out.push_str("\x1b[m");
    *attrs = CellAttrs::default();
    set_attrs(out, attrs, cell.attrs());
    out.push(cell.symbol());
}

/// Mid-row blanks: erase (ECH keeps the cursor) with the run's background, then move past.
fn flush_blanks(
    out: &mut String,
    attrs: &mut CellAttrs,
    run: Option<(u16, Color)>,
    erase_defaults: bool,
) {
    let Some((length, bg)) = run else {
        return;
    };
    if bg != Color::Default || erase_defaults {
        set_attrs(out, attrs, CellAttrs::blank(bg));
        let _ = write!(out, "\x1b[{length}X");
    }
    let _ = write!(out, "\x1b[{length}C");
}

#[test]
fn color_parameters_match_standard_sgr_for_every_byte() {
    for (base, bright, extended) in [(30, 90, 38), (40, 100, 48)] {
        let mut out = String::new();
        push_color(&mut out, Color::Default, base, bright, extended);
        assert!(out.is_empty());
        for n in 0..=u8::MAX {
            let expected = match n {
                0..=7 => format!(";{}", base + n),
                8..=15 => format!(";{}", bright + (n - 8)),
                _ => format!(";{extended};5;{n}"),
            };
            out.clear();
            push_color(&mut out, Color::Idx(n), base, bright, extended);
            assert_eq!(out, expected);
            let (g, b) = (255 - n, n.rotate_left(1));
            out.clear();
            push_color(&mut out, Color::Rgb(n, g, b), base, bright, extended);
            assert_eq!(out, format!(";{extended};2;{n};{g};{b}"));
        }
    }
}

/// UTF-16 code units of UTF-8 text: one per scalar, two for scalars outside the BMP.
pub(crate) fn utf16_units(text: &str) -> usize {
    text.bytes()
        .map(|byte| match byte {
            0x80..=0xbf => 0,
            0xf0..=0xff => 2,
            _ => 1,
        })
        .sum()
}
