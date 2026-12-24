//! The feed path: scanner tokens are applied to the grid directly, in stream order.

use super::super::grid::Screen;
use super::super::marks::{MarkKind, Window};
use super::super::query::{self, DetectedQuery};
use super::super::scanner::{Params, Seq, Token};
use super::super::tracker::{LINK_CAP, Tracker, apply_sgr};
use super::{FeedOutput, ScreenModel};

pub(super) fn feed(model: &mut ScreenModel, bytes: &[u8]) -> FeedOutput {
    let ScreenModel {
        screen,
        scanner,
        tracker,
    } = model;
    let mut feeder = Feeder {
        screen,
        tracker,
        queries: Vec::new(),
    };
    scanner.scan(bytes, &mut |token| feeder.token(token));
    FeedOutput {
        queries: feeder.queries,
    }
}

/// The normal screen's visible window, or `None` while the alternate screen is active.
pub(super) fn normal_window(screen: &Screen) -> Option<Window> {
    (!screen.alternate_active()).then(|| Window {
        top: screen.normal().absolute_top(),
        rows: screen.size().1,
    })
}

pub(super) struct Feeder<'a> {
    pub(super) screen: &'a mut Screen,
    pub(super) tracker: &'a mut Tracker,
    pub(super) queries: Vec<DetectedQuery>,
}

/// The numeric parameters of a CSI, by position; missing ones are zero.
fn param(params: &Params, index: usize) -> u16 {
    params
        .groups()
        .nth(index)
        .and_then(|group| group.first().copied())
        .unwrap_or(0)
}

impl Feeder<'_> {
    /// Records an activation or deactivation of `kind` at the current point in the stream.
    pub(super) fn mark(&mut self, kind: MarkKind, active: bool) {
        let window = normal_window(self.screen);
        if window.is_some() {
            self.tracker.marks.prune(self.screen.normal().discarded());
        }
        if active {
            self.tracker.marks.activate(kind, window);
        } else {
            self.tracker.marks.deactivate(kind, window);
        }
    }

    /// Runs `change` and records the transitions it caused in the tracked attributes and modes.
    pub(super) fn tracking(&mut self, change: impl FnOnce(&mut Self)) {
        let attribute = self.tracker.unsupported != 0;
        let mode = self.tracker.unsupported_mode();
        change(self);
        let now = self.tracker.unsupported != 0;
        if attribute != now {
            self.mark(MarkKind::UnsupportedAttribute, now);
        }
        let now = self.tracker.unsupported_mode();
        if mode != now {
            self.mark(MarkKind::UnsupportedMode, now);
        }
    }

    fn report_unrestorable(&mut self) {
        let rows = self.screen.take_unrestorable();
        self.tracker
            .marks
            .add(MarkKind::UnsupportedAttribute, rows.normal, rows.alternate);
    }

    fn token(&mut self, token: Token<'_>) {
        if let Token::Text(raw) = token {
            self.text(raw);
            self.report_unrestorable();
            return;
        }
        match token {
            Token::Text(_) => {}
            Token::Shift { shift_out } => self.tracker.charsets.invoke(u8::from(shift_out)),
            Token::Dropped { osc_payload } => {
                if let Some(payload) = osc_payload {
                    self.osc(payload, true);
                }
            }
            Token::Seq(seq) => match seq {
                Seq::Esc {
                    intermediates,
                    final_byte,
                } => self.esc(intermediates, final_byte),
                Seq::Csi {
                    intermediates,
                    params,
                    final_byte,
                } => {
                    self.csi(intermediates, params, final_byte);
                    self.report_unrestorable();
                }
                Seq::Osc { payload, truncated } => self.osc(payload, truncated),
                Seq::Other => {}
            },
        }
        self.screen.break_join();
    }

    fn esc(&mut self, intermediates: &[u8], final_byte: u8) {
        match (intermediates, final_byte) {
            ([], b'c') => {
                self.screen.reset();
                self.tracker.reset();
            }
            ([], b'7') => self.save_cursor(),
            ([], b'8') => self.restore_cursor(),
            ([], b'D') => self.screen.index(),
            ([], b'E') => {
                self.screen.carriage_return();
                self.screen.index();
            }
            ([], b'M') => self.screen.reverse_index(),
            ([], b'H') => {
                let (cols, _) = self.screen.size();
                let (_, col) = self.screen.cursor();
                if col < cols {
                    self.tracker.set_tab_stop(col, cols);
                }
            }
            ([], b'=') => self.screen.modes.application_keypad = true,
            ([], b'>') => self.screen.modes.application_keypad = false,
            ([b'#'], b'8') => self.screen.alignment_pattern(),
            // Character set designations and shifts.
            _ => self.tracker.charsets.escape(intermediates, final_byte),
        }
    }

    /// DECSC and its aliases.
    pub(super) fn save_cursor(&mut self) {
        self.screen.save_cursor();
        self.tracker
            .save_cursor(self.screen.attrs(), self.screen.origin);
    }

    /// DECRC and its aliases.
    pub(super) fn restore_cursor(&mut self) {
        self.tracking(|feeder| {
            let state = feeder.tracker.restore_cursor();
            feeder.screen.set_attrs(state.attrs);
            feeder.screen.origin = state.origin;
            feeder.screen.restore_cursor();
        });
    }

    fn csi(&mut self, intermediates: &[u8], params: &Params, final_byte: u8) {
        let (private, rest) = match intermediates.split_first() {
            Some((marker @ 0x3c..=0x3f, rest)) => (Some(*marker), rest),
            _ => (None, intermediates),
        };
        match (private, rest) {
            (None, []) => self.plain_csi(params, final_byte),
            (Some(b'?'), []) => match final_byte {
                b'h' | b'l' => self.private_modes(params, final_byte == b'h'),
                // No cell is ever protected, so the selective forms erase everything.
                b'J' | b'K' => self.plain_csi(params, final_byte),
                _ => {}
            },
            (Some(marker @ (b'>' | b'<' | b'=')), []) if final_byte == b'u' => {
                self.tracker
                    .kitty(marker, param(params, 0), param(params, 1));
            }
            (Some(b'?') | None, [b'$']) if final_byte == b'p' => {
                self.mode_query(private.is_some(), params.first());
            }
            (None, [b' ']) if final_byte == b'q' => {
                let style = u8::try_from(params.first()).unwrap_or(u8::MAX);
                if style <= 6 {
                    self.screen.modes.cursor_style = (style != 0).then_some(style);
                }
            }
            (None, [b'!']) if final_byte == b'p' => self.tracking(|feeder| {
                feeder.screen.soft_reset();
                feeder.tracker.soft_reset();
            }),
            _ => {}
        }
    }

    fn plain_csi(&mut self, params: &Params, final_byte: u8) {
        let first = params.first();
        let count = first.max(1);
        let single = params.group_count() <= 1 && params.all_zero();
        match final_byte {
            b'm' => self.sgr(params),
            b'A' => self.screen.move_up(count),
            b'B' => self.screen.move_down(count),
            b'C' | b'a' => self.screen.move_right(count),
            b'D' => self.screen.move_left(count),
            b'E' | b'F' => {
                if final_byte == b'E' {
                    self.screen.move_down(count);
                } else {
                    self.screen.move_up(count);
                }
                self.screen.carriage_return();
            }
            b'G' | b'`' => self.screen.move_to_column(count - 1),
            b'H' | b'f' => {
                let col = param(params, 1).max(1) - 1;
                self.screen.move_to(count - 1, col);
            }
            b'd' => self.screen.move_to_row(count - 1),
            b'e' => self.screen.move_rows(count),
            b'I' => self.tab(count),
            b'Z' => self.back_tab(count),
            b'J' if first == 3 => self.screen.clear_history(),
            b'J' => {
                if first == 2 && self.screen.alternate_active() {
                    self.tracker.alt_cleared();
                }
                self.screen.erase_display(first);
            }
            b'K' => self.screen.erase_line(first),
            b'X' => self.screen.erase_chars(count),
            b'@' => self.screen.insert_chars(count),
            b'P' => self.screen.delete_chars(count),
            b'L' | b'M' => self.screen.shift_lines_at_cursor(count, final_byte == b'L'),
            b'S' => self.screen.scroll_up(count),
            b'T' => self.screen.scroll_down(count),
            b'b' => self.screen.repeat(count),
            b'g' => {
                let (cols, _) = self.screen.size();
                let (_, col) = self.screen.cursor();
                self.tracker.clear_tab_stops(first, col, cols);
            }
            b'h' | b'l' if params.groups().any(|group| group.first() == Some(&4)) => {
                self.tracking(|feeder| feeder.tracker.insert = final_byte == b'h');
            }
            b'r' => {
                let (_, rows) = self.screen.size();
                let bottom = match param(params, 1) {
                    bottom if bottom == 0 || bottom > rows => rows,
                    bottom => bottom,
                };
                // xterm.js ignores margins whose top is not above their bottom.
                if bottom > count {
                    self.screen.set_margins(count - 1, bottom - 1);
                }
            }
            b's' if single => self.save_cursor(),
            b'u' if single => self.restore_cursor(),
            b'c' if params.all_zero() => {
                self.queries.push(DetectedQuery::PrimaryDeviceAttributes);
            }
            b'n' if params.group_count() == 1 => match first {
                5 => self.queries.push(DetectedQuery::DeviceStatus),
                6 => {
                    let (row, col) = self.screen.cursor();
                    self.queries.push(DetectedQuery::CursorPosition {
                        row: row.saturating_add(1),
                        col: col.saturating_add(1),
                    });
                }
                _ => {}
            },
            _ => {}
        }
    }

    fn sgr(&mut self, params: &Params) {
        self.tracking(|feeder| {
            let mut attrs = feeder.screen.attrs();
            apply_sgr(params, &mut attrs, feeder.tracker);
            feeder.screen.set_attrs(attrs);
        });
    }

    fn osc(&mut self, payload: &[u8], truncated: bool) {
        self.tracker.shell_marks.observe(payload, truncated);
        let Some(link) = payload.strip_prefix(b"8;") else {
            query::color_queries(payload, &mut self.queries);
            return;
        };
        let uri = link
            .iter()
            .position(|byte| *byte == b';')
            .and_then(|at| link.get(at + 1..))
            .unwrap_or_default();
        let open = !uri.is_empty();
        if open != self.tracker.link_open {
            self.mark(MarkKind::Osc8Link, open);
        }
        self.tracker.link_open = open;
        self.tracker.link = (open && !truncated && link.len() <= LINK_CAP).then(|| link.to_vec());
    }
}
