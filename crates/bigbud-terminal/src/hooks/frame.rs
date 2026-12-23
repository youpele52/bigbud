//! Fixed-size framing for normalized facts. Authentication belongs to ingress.
use crate::hooks::Fact;
use std::io::{self, Read, Write};

const VERSION: u8 = 1;
pub(crate) const FRAME_BYTES: usize = 26;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Frame {
    pub launch: u64,
    pub fact: Fact,
}

impl Frame {
    /// The caller must set an I/O deadline on the transport before reading.
    pub fn read_from(mut input: impl Read) -> io::Result<Self> {
        let mut bytes = [0; FRAME_BYTES];
        input.read_exact(&mut bytes)?;
        let (header, fields) = bytes.split_at(2);
        let [version, kind] = header else {
            return Err(invalid());
        };
        if *version != VERSION {
            return Err(invalid());
        }
        let mut fields = fields.chunks_exact(8);
        let mut next = || {
            fields
                .next()
                .and_then(|field| <[u8; 8]>::try_from(field).ok())
                .map(u64::from_be_bytes)
                .ok_or_else(invalid)
        };
        let (launch, turn, request) = (next()?, next()?, next()?);
        let fact = match (*kind, turn, request) {
            (1, turn, 0) => Fact::Started { turn },
            (2, turn, request) => Fact::ApprovalRequested { turn, request },
            (3, turn, request) => Fact::ApprovalResolved { turn, request },
            (4, turn, 0) => Fact::Completed { turn },
            (5, turn, 0) => Fact::Failed { turn },
            (6, turn, 0) => Fact::Interrupted { turn },
            (7, 0, 0) => Fact::Exited,
            (8, 0, 0) => Fact::Observed,
            (9, 0, 0) => Fact::Degraded,
            (10, turn, request) => Fact::QuestionRequested { turn, request },
            (11, turn, request) => Fact::QuestionResolved { turn, request },
            _ => return Err(invalid()),
        };
        Ok(Self { launch, fact })
    }

    pub fn write_to(self, mut output: impl Write) -> io::Result<()> {
        let (kind, turn, request) = match self.fact {
            Fact::Started { turn } => (1, turn, 0),
            Fact::ApprovalRequested { turn, request } => (2, turn, request),
            Fact::ApprovalResolved { turn, request } => (3, turn, request),
            Fact::Completed { turn } => (4, turn, 0),
            Fact::Failed { turn } => (5, turn, 0),
            Fact::Interrupted { turn } => (6, turn, 0),
            Fact::Exited => (7, 0, 0),
            Fact::Observed => (8, 0, 0),
            Fact::Degraded => (9, 0, 0),
            Fact::QuestionRequested { turn, request } => (10, turn, request),
            Fact::QuestionResolved { turn, request } => (11, turn, request),
        };
        output.write_all(&[VERSION, kind])?;
        output.write_all(&self.launch.to_be_bytes())?;
        output.write_all(&turn.to_be_bytes())?;
        output.write_all(&request.to_be_bytes())
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid terminal hook frame")
}

#[cfg(test)]
#[path = "frame.tests.rs"]
mod tests;
