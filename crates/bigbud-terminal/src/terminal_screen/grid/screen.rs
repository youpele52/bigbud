//! Both screens, the current attributes and the input modes a snapshot restores.

use super::buffer::Buffer;
use super::cell::{Cell, CellAttrs};
use super::width::JoinState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum MouseMode {
    #[default]
    None,
    Press,
    PressRelease,
    ButtonMotion,
    AnyMotion,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum MouseEncoding {
    #[default]
    Default,
    Utf8,
    Sgr,
}

/// DECSCUSR 1 to 6; `None` is the client's own default style.
pub(crate) type CursorStyle = Option<u8>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct InputModes {
    pub(crate) application_cursor: bool,
    pub(crate) application_keypad: bool,
    pub(crate) bracketed_paste: bool,
    pub(crate) hide_cursor: bool,
    pub(crate) cursor_style: CursorStyle,
    pub(crate) mouse_mode: MouseMode,
    pub(crate) mouse_encoding: MouseEncoding,
}

/// Absolute normal-screen lines, or the alternate screen, that hold a cell xterm.js draws but
/// no snapshot can re-create: an empty cell with an underline or inverse.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Unrestorable {
    pub(crate) normal: Option<(u64, u64)>,
    pub(crate) alternate: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Screen {
    pub(super) normal: Buffer,
    pub(super) alternate: Buffer,
    pub(super) alternate_active: bool,
    /// An empty cell with the current attributes.
    pub(super) template: Cell,
    pub(super) join: JoinState,
    pub(super) unrestorable: Unrestorable,
    /// DECOM: cursor positions are relative to the margins.
    pub(crate) origin: bool,
    pub(crate) modes: InputModes,
}

impl Screen {
    pub(crate) fn new(cols: u16, rows: u16, history_cap: usize) -> Self {
        Self {
            normal: Buffer::with_history(cols, rows, history_cap),
            alternate: Buffer::empty(cols, rows),
            alternate_active: false,
            template: Cell::EMPTY,
            join: JoinState::default(),
            unrestorable: Unrestorable::default(),
            origin: false,
            modes: InputModes::default(),
        }
    }

    /// RIS. xterm.js keeps the cursor's visibility.
    pub(crate) fn reset(&mut self) {
        let modes = InputModes {
            hide_cursor: self.modes.hide_cursor,
            ..InputModes::default()
        };
        let (cols, rows) = self.size();
        *self = Self {
            modes,
            ..Self::new(cols, rows, self.normal.history_cap)
        };
    }

    pub(crate) fn size(&self) -> (u16, u16) {
        (self.normal.cols, self.normal.rows)
    }

    pub(crate) fn history_cap(&self) -> usize {
        self.normal.history_cap
    }

    pub(crate) fn resize(&mut self, cols: u16, rows: u16) {
        let before = self.active().x;
        self.normal.resize(cols, rows);
        self.alternate.resize(cols, rows);
        if self.active().x != before {
            // The character before the cursor is no longer the one printed last.
            self.break_join();
        }
    }

    pub(crate) fn alternate_active(&self) -> bool {
        self.alternate_active
    }

    pub(crate) fn normal(&self) -> &Buffer {
        &self.normal
    }

    pub(crate) fn alternate(&self) -> &Buffer {
        &self.alternate
    }

    pub(crate) fn active(&self) -> &Buffer {
        if self.alternate_active {
            &self.alternate
        } else {
            &self.normal
        }
    }

    pub(super) fn active_mut(&mut self) -> &mut Buffer {
        if self.alternate_active {
            &mut self.alternate
        } else {
            &mut self.normal
        }
    }

    /// `(row, column)`; the column is at least the width while a wrap is pending.
    pub(crate) fn cursor(&self) -> (u16, u16) {
        let buffer = self.active();
        (buffer.y, buffer.x)
    }

    pub(crate) fn attrs(&self) -> CellAttrs {
        self.template.attrs()
    }

    pub(crate) fn set_attrs(&mut self, attrs: CellAttrs) {
        self.template = Cell::template(attrs);
    }

    /// Control characters and escape sequences end a joined character.
    pub(crate) fn break_join(&mut self) {
        self.join = JoinState::default();
    }

    /// Enters the alternate screen: xterm.js fills it with the current background and carries
    /// the cursor over, a pending wrap included.
    pub(crate) fn enter_alternate(&mut self) {
        if self.alternate_active {
            return;
        }
        let fill = self.template.erased();
        self.alternate.show_blank(fill);
        (self.alternate.x, self.alternate.y) = (self.normal.x, self.normal.y);
        self.alternate_active = true;
    }

    /// Leaves the alternate screen, which xterm.js clears, and carries the cursor back.
    pub(crate) fn leave_alternate(&mut self) {
        if !self.alternate_active {
            return;
        }
        (self.normal.x, self.normal.y) = (self.alternate.x, self.alternate.y);
        self.alternate.release();
        self.alternate_active = false;
    }

    /// Rows printed since the last call that need reporting.
    pub(crate) fn take_unrestorable(&mut self) -> Unrestorable {
        std::mem::take(&mut self.unrestorable)
    }

    pub(super) fn note_unrestorable(&mut self) {
        if self.alternate_active {
            self.unrestorable.alternate = true;
            return;
        }
        let top = self.normal.absolute_top();
        let bottom = top.saturating_add(u64::from(self.normal.rows) - 1);
        let first = self.unrestorable.normal.map_or(top, |(first, _)| first);
        self.unrestorable.normal = Some((first.min(top), bottom));
    }

    pub(crate) fn heap_bytes(&self) -> usize {
        self.normal.heap_bytes() + self.alternate.heap_bytes()
    }
}
