//! DECSET/DECRST and DECRQM, as xterm.js applies them.

use super::super::grid::{MouseEncoding, MouseMode};
use super::super::query::{DetectedQuery, ModeState};
use super::super::scanner::Params;
use super::feed::{Feeder, normal_window};

impl Feeder<'_> {
    pub(super) fn private_modes(&mut self, params: &Params, enable: bool) {
        for group in params.groups() {
            let mode = group.first().copied().unwrap_or(0);
            self.tracking(|feeder| feeder.private_mode(mode, enable));
        }
    }

    fn private_mode(&mut self, mode: u16, enable: bool) {
        if self.tracker.set_private_mode(mode, enable) {
            return;
        }
        let modes = &mut self.screen.modes;
        match mode {
            1 => modes.application_cursor = enable,
            6 => self.screen.set_origin(enable),
            9 | 1000 | 1002 | 1003 => {
                // Resetting any of them turns mouse reports off.
                modes.mouse_mode = match mode {
                    _ if !enable => MouseMode::None,
                    9 => MouseMode::Press,
                    1000 => MouseMode::PressRelease,
                    1002 => MouseMode::ButtonMotion,
                    _ => MouseMode::AnyMotion,
                };
            }
            25 => modes.hide_cursor = !enable,
            47 | 1047 | 1049 => self.switch_screen(enable, mode == 1049),
            1005 if enable => modes.mouse_encoding = MouseEncoding::Utf8,
            1006 if enable => modes.mouse_encoding = MouseEncoding::Sgr,
            1005 | 1006 => modes.mouse_encoding = MouseEncoding::Default,
            1048 if enable => self.save_cursor(),
            1048 => self.restore_cursor(),
            2004 => modes.bracketed_paste = enable,
            _ => {}
        }
    }

    fn switch_screen(&mut self, alternate: bool, with_cursor: bool) {
        if alternate && with_cursor {
            self.save_cursor();
        }
        if alternate != self.screen.alternate_active() {
            let before = normal_window(self.screen);
            if alternate {
                self.screen.enter_alternate();
            } else {
                self.screen.leave_alternate();
            }
            let window = before.or_else(|| normal_window(self.screen));
            self.tracker.switch_screen(alternate, window);
        }
        if !alternate && with_cursor {
            self.restore_cursor();
        }
    }

    pub(super) fn mode_query(&mut self, private: bool, mode: u16) {
        let modes = self.screen.modes;
        let state = if private {
            match mode {
                1 => Some(modes.application_cursor),
                6 => Some(self.screen.origin),
                25 => Some(!modes.hide_cursor),
                47 | 1047 | 1049 => Some(self.screen.alternate_active()),
                9 => Some(modes.mouse_mode == MouseMode::Press),
                1000 => Some(modes.mouse_mode == MouseMode::PressRelease),
                1002 => Some(modes.mouse_mode == MouseMode::ButtonMotion),
                1003 => Some(modes.mouse_mode == MouseMode::AnyMotion),
                1005 => Some(modes.mouse_encoding == MouseEncoding::Utf8),
                1006 => Some(modes.mouse_encoding == MouseEncoding::Sgr),
                2004 => Some(modes.bracketed_paste),
                _ => self.tracker.private_mode(mode),
            }
        } else {
            (mode == 4).then_some(self.tracker.insert)
        };
        if let Some(set) = state {
            self.queries.push(DetectedQuery::ModeStatus {
                private,
                mode,
                state: if set {
                    ModeState::Set
                } else {
                    ModeState::Reset
                },
            });
        }
    }
}
