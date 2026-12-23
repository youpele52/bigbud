//! The host-side terminal grid. It is applied directly from the scanner's tokens and follows
//! xterm.js (`Buffer`, `BufferLine`, `InputHandler.print` and its editing handlers), because a
//! snapshot is only right when xterm.js would have drawn the same cells.

mod buffer;
#[path = "buffer.resize.rs"]
mod buffer_resize;
mod cell;
mod row;
mod screen;
#[path = "screen.edit.rs"]
mod screen_edit;
#[path = "screen.print.rs"]
mod screen_print;
#[cfg(test)]
mod tests;
mod width;
#[path = "width.table.rs"]
mod width_table;

pub(crate) use buffer::Buffer;
pub(crate) use cell::{Cell, CellAttrs, Color};
pub(crate) use row::Row;
pub(crate) use screen::{InputModes, MouseEncoding, MouseMode, Screen};
