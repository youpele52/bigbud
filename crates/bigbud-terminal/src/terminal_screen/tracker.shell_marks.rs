//! Tagged bigbud shell markers (OSC 133 with `bb=1`), remembered so a snapshot can tell a
//! reattaching view whether the shell is at a prompt or running a command, and which folder
//! the prompt was in. Untagged and foreign markers are ignored; a full reset (RIS) forgets all.

/// Longest `cwd_url` value kept; longer values are dropped, never cut.
pub(crate) const SHELL_MARK_CWD_CAP: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShellMarkKind {
    /// `A`: a prompt was drawn.
    Prompt,
    /// `C`: a command started.
    Running,
    /// `D`: a command finished (bigbud sends it untagged; it counts after a tagged marker).
    Finished,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ShellMarks {
    last: Option<ShellMarkKind>,
    /// Still URL-encoded, exactly as the shell sent it with `cwd_full=1`.
    cwd_url: Option<Vec<u8>>,
}

impl ShellMarks {
    /// Reads one OSC payload (everything between `ESC ]` and the terminator).
    pub(crate) fn observe(&mut self, payload: &[u8], truncated: bool) {
        let Some(body) = payload.strip_prefix(b"133;") else {
            return;
        };
        if truncated {
            return;
        }
        let mut fields = body.split(|byte| *byte == b';');
        let kind = match fields.next() {
            Some(b"A") => ShellMarkKind::Prompt,
            Some(b"C") => ShellMarkKind::Running,
            Some(b"D") => ShellMarkKind::Finished,
            _ => return,
        };
        let mut tagged = false;
        let mut cwd_url = None;
        let mut cwd_full = false;
        for field in fields {
            match field.split_at(field.iter().position(|b| *b == b'=').unwrap_or(field.len())) {
                (b"bb", b"=1") => tagged = true,
                (b"cwd_url", value) if cwd_url.is_none() => cwd_url = value.get(1..),
                (b"cwd_full", b"=1") => cwd_full = true,
                _ => {}
            }
        }
        if kind == ShellMarkKind::Finished {
            // bigbud's `D` carries no tag: it counts only in a pane that already sent one.
            if self.last.is_some() {
                self.last = Some(kind);
            }
            return;
        }
        if !tagged {
            return;
        }
        self.last = Some(kind);
        if kind == ShellMarkKind::Prompt {
            self.cwd_url = cwd_url
                .filter(|value| cwd_full && is_encoded_value(value))
                .map(<[u8]>::to_vec);
        }
    }

    /// Heap held, counted in the model's `estimated_bytes`.
    pub(crate) fn heap_bytes(&self) -> usize {
        self.cwd_url.as_ref().map_or(0, Vec::capacity)
    }

    /// The marker a restored view needs, or nothing before any tagged marker.
    pub(crate) fn write_restored(&self, out: &mut String) {
        match self.last {
            None => {}
            Some(ShellMarkKind::Running) => out.push_str("\x1b]133;C;bb=1\x07"),
            Some(ShellMarkKind::Prompt | ShellMarkKind::Finished) => {
                out.push_str("\x1b]133;A;bb=1;restored=1");
                if let Some(cwd) = self.cwd_url.as_deref() {
                    // Checked by `is_encoded_value`: printable ASCII without separators.
                    out.push_str(";cwd_url=");
                    out.extend(cwd.iter().map(|byte| char::from(*byte)));
                    out.push_str(";cwd_full=1");
                }
                out.push('\x07');
            }
        }
    }
}

/// A non-empty URL-encoded value that cannot end or extend the marker: printable ASCII with no
/// `;`, within the cap.
fn is_encoded_value(value: &[u8]) -> bool {
    !value.is_empty()
        && value.len() <= SHELL_MARK_CWD_CAP
        && value
            .iter()
            .all(|byte| byte.is_ascii_graphic() && *byte != b';')
}
