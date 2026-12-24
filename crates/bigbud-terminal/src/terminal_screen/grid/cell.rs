//! One grid cell in 16 bytes: a character, packed colours and flags. Joined characters
//! (combining marks, ZWJ emoji) live on the row, because almost no cell has them.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Color {
    #[default]
    Default,
    Idx(u8),
    Rgb(u8, u8, u8),
}

/// `0` is the default colour; the top byte tells an index from an RGB value.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct PackedColor(u32);

const INDEXED: u8 = 1;
const RGB: u8 = 2;

impl From<Color> for PackedColor {
    fn from(color: Color) -> Self {
        Self(match color {
            Color::Default => 0,
            Color::Idx(index) => u32::from_be_bytes([INDEXED, 0, 0, index]),
            Color::Rgb(red, green, blue) => u32::from_be_bytes([RGB, red, green, blue]),
        })
    }
}

impl From<PackedColor> for Color {
    fn from(packed: PackedColor) -> Self {
        match packed.0.to_be_bytes() {
            [INDEXED, _, _, index] => Self::Idx(index),
            [RGB, red, green, blue] => Self::Rgb(red, green, blue),
            _ => Self::Default,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CellAttrs {
    pub(crate) fg: Color,
    pub(crate) bg: Color,
    pub(crate) bold: bool,
    pub(crate) dim: bool,
    pub(crate) italic: bool,
    pub(crate) underline: bool,
    pub(crate) inverse: bool,
}

impl CellAttrs {
    /// xterm.js erases with the background colour only.
    pub(crate) fn blank(bg: Color) -> Self {
        Self {
            bg,
            ..Self::default()
        }
    }
}

const BOLD: u16 = 1;
const DIM: u16 = 1 << 1;
const ITALIC: u16 = 1 << 2;
const UNDERLINE: u16 = 1 << 3;
const INVERSE: u16 = 1 << 4;
const WIDE: u16 = 1 << 5;
const SPACER: u16 = 1 << 6;
const JOINED: u16 = 1 << 7;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Cell {
    /// `'\0'` is an empty cell.
    symbol: char,
    fg: PackedColor,
    bg: PackedColor,
    flags: u16,
}
const _: () = assert!(size_of::<Cell>() == 16);

impl Cell {
    pub(crate) const EMPTY: Self = Self {
        symbol: '\0',
        fg: PackedColor(0),
        bg: PackedColor(0),
        flags: 0,
    };

    /// An empty cell that carries `attrs`; the template the current attributes print with.
    pub(crate) fn template(attrs: CellAttrs) -> Self {
        let flags = [
            (attrs.bold, BOLD),
            (attrs.dim, DIM),
            (attrs.italic, ITALIC),
            (attrs.underline, UNDERLINE),
            (attrs.inverse, INVERSE),
        ]
        .into_iter()
        .filter(|(on, _)| *on)
        .fold(0, |flags, (_, bit)| flags | bit);
        Self {
            symbol: '\0',
            fg: attrs.fg.into(),
            bg: attrs.bg.into(),
            flags,
        }
    }

    /// What erasing leaves behind: this cell's background and nothing else.
    pub(crate) fn erased(self) -> Self {
        Self {
            bg: self.bg,
            ..Self::EMPTY
        }
    }

    pub(crate) fn with_symbol(self, symbol: char) -> Self {
        Self { symbol, ..self }
    }

    pub(crate) fn into_wide(self) -> Self {
        Self {
            flags: self.flags | WIDE,
            ..self
        }
    }

    /// The zero-width second half of a wide character, or a mark that joined nothing.
    pub(crate) fn into_spacer(self) -> Self {
        Self {
            flags: self.flags | SPACER,
            ..self
        }
    }

    pub(super) fn set_joined(&mut self) {
        self.flags |= JOINED;
    }

    pub(super) fn is_joined(self) -> bool {
        self.flags & JOINED != 0
    }

    pub(crate) fn symbol(self) -> char {
        self.symbol
    }

    pub(crate) fn has_contents(self) -> bool {
        self.symbol != '\0'
    }

    pub(crate) fn is_wide(self) -> bool {
        self.flags & WIDE != 0
    }

    pub(crate) fn is_spacer(self) -> bool {
        self.flags & SPACER != 0
    }

    /// Underline and inverse are visible even on an empty cell.
    pub(crate) fn shows_when_empty(self) -> bool {
        self.flags & (UNDERLINE | INVERSE) != 0
    }

    pub(crate) fn attrs(self) -> CellAttrs {
        CellAttrs {
            fg: self.fg.into(),
            bg: self.bg.into(),
            bold: self.flags & BOLD != 0,
            dim: self.flags & DIM != 0,
            italic: self.flags & ITALIC != 0,
            underline: self.flags & UNDERLINE != 0,
            inverse: self.flags & INVERSE != 0,
        }
    }

    pub(crate) fn bg(self) -> Color {
        self.bg.into()
    }
}
