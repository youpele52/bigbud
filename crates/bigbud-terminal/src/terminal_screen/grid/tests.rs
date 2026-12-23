//! Grid rules that the corpus does not single out. Expected values come from xterm.js.

use super::super::ScreenModel;
use super::super::tests::{Dump, dump};
use super::{Color, Screen};

fn run(cols: u16, rows: u16, input: &str) -> Dump {
    let mut model = ScreenModel::new(cols, rows, 10).unwrap();
    let _ = model.feed(input.as_bytes());
    dump(&model)
}

#[test]
fn joined_emoji_take_the_cells_of_their_first_character() {
    let dump = run(10, 1, "👩\u{200d}💻x🥲e\u{301}");
    assert_eq!(dump.line(0), "👩\u{200d}💻x🥲e\u{301}");
    assert_eq!(dump.cell(0, 2).unwrap().text, "x");
    // Unicode 11 widths: this Unicode 13 emoji is one cell wide.
    assert_eq!(dump.cell(0, 4).unwrap().text, "e\u{301}");
    assert_eq!(dump.cursor, (0, 5));
}

#[test]
fn a_sequence_between_base_and_mark_keeps_them_apart() {
    let dump = run(10, 1, "e\x1b[1m\u{301}x");
    assert_eq!(dump.cell(0, 0).unwrap().text, "e");
    let mark = dump.cell(0, 1).unwrap();
    assert_eq!((mark.text.as_str(), mark.width), ("\u{301}", 0));
    assert_eq!(dump.cell(0, 2).unwrap().text, "x");
}

#[test]
fn a_lone_mark_during_a_pending_wrap_draws_nothing_and_a_second_one_wraps() {
    assert_eq!(run(4, 2, "abcd\x1b[m\u{301}").cursor, (0, 5));
    assert_eq!(run(4, 2, "abcd\x1b[m\u{301}\x1b[1K").cursor, (0, 4));
    let dump = run(4, 2, "abcd\x1b[m\u{301}\x1b[m\u{301}x");
    assert_eq!(dump.line(0), "abcd");
    assert_eq!(dump.cell(1, 1).unwrap().text, "x");
}

#[test]
fn a_half_covered_wide_character_goes_before_the_wrap() {
    let dump = run(4, 2, "ab中\x1b[1;4H中");
    assert_eq!(dump.line(0), "ab");
    assert_eq!(dump.cell(0, 3).unwrap().width, 1);
    assert_eq!(dump.line(1), "中");
}

#[test]
fn repeat_uses_the_character_printed_just_before() {
    assert_eq!(run(10, 1, "ab\x1b[3b").line(0), "abbbb");
    assert_eq!(run(10, 1, "中\x1b[2b").line(0), "中中中");
    assert_eq!(run(10, 1, "ab\r\x1b[3b").line(0), "ab");
}

#[test]
fn a_huge_repeat_is_bounded_by_the_lines_kept() {
    let dump = run(4, 2, "x\x1b[65535b");
    assert_eq!(dump.scrollback.len(), 10);
}

#[test]
fn soft_reset_restores_input_modes_but_not_mouse_tracking() {
    let mut screen = Screen::new(5, 2, 0);
    screen.modes.application_keypad = true;
    screen.modes.application_cursor = true;
    screen.modes.cursor_style = Some(5);
    screen.modes.mouse_encoding = super::MouseEncoding::Sgr;
    screen.soft_reset();
    assert!(!screen.modes.application_keypad && !screen.modes.application_cursor);
    assert_eq!(screen.modes.cursor_style, None);
    assert_eq!(screen.modes.mouse_encoding, super::MouseEncoding::Sgr);
}

#[test]
fn joined_text_is_bounded_and_counted() {
    let mut model = ScreenModel::new(10, 1, 0).unwrap();
    let before = model.estimated_bytes();
    let _ = model.feed(format!("e{}", "\u{301}".repeat(10_000)).as_bytes());
    let used = model.estimated_bytes() - before;
    assert!((128..2_048).contains(&used), "{used} bytes");
}

#[test]
fn editing_moves_joined_characters_with_their_cells() {
    let dump = run(8, 1, "abe\u{301}d\x1b[1;1H\x1b[2@");
    assert_eq!(dump.line(0), "  abe\u{301}d");
    let dump = run(8, 1, "abe\u{301}d\x1b[1;1H\x1b[2P");
    assert_eq!(dump.line(0), "e\u{301}d");
    assert_eq!(run(8, 1, "abe\u{301}d\x1b[1;3H\x1b[X").line(0), "ab d");
}

#[test]
fn scrolling_with_a_background_fills_the_new_line() {
    let dump = run(3, 2, "\x1b[42m\n\nx");
    assert_eq!(dump.cell(1, 2).unwrap().bg, Color::Idx(2));
    assert_eq!(dump.scrollback.len(), 1);
}

#[test]
fn a_character_wider_than_the_terminal_leaves_nothing_to_join() {
    let mut model = ScreenModel::new(1, 1, 0).unwrap();
    let _ = model.feed("👩".as_bytes());
    model.resize(4, 1).unwrap();
    let _ = model.feed("\u{200d}x".as_bytes());
    assert_eq!(dump(&model).cell(0, 0).unwrap().width, 0);
    assert_eq!(dump(&model).cell(0, 1).unwrap().text, "x");
}
