use bigbud_terminal::hooks::local_socket::{self, LocalListener, LocalStream, SocketIdentity};
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

// A slow launcher must not hold up the companion's status/revocation command stream.
const IO_SLICE: Duration = Duration::from_millis(20);
const LAUNCH_DEADLINE: Duration = Duration::from_millis(750);

pub(super) struct LaunchListener {
    listener: LocalListener,
    identity: SocketIdentity,
    path: PathBuf,
    sequence: u64,
    pending: Option<(Instant, LocalStream)>,
}

impl LaunchListener {
    pub(super) fn bind(path: &Path) -> io::Result<Self> {
        let (listener, identity) = local_socket::bind_private(path)?;
        Ok(Self {
            listener,
            identity,
            path: path.to_owned(),
            sequence: 0,
            pending: None,
        })
    }

    pub(super) fn poll(&mut self) -> io::Result<Option<Value>> {
        if self
            .pending
            .as_ref()
            .is_some_and(|(deadline, _)| *deadline > Instant::now())
        {
            return Ok(None);
        }
        self.pending = None;
        let mut stream = match self.listener.accept() {
            Ok(stream) => stream,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(None),
            Err(e) => return Err(e),
        };
        let start = Instant::now();
        let Ok(line) = stream.read_line_before(super::MAX_COMMAND, start + IO_SLICE) else {
            return Ok(None);
        };
        let Ok(request) = serde_json::from_slice::<Value>(&line) else {
            return Ok(None);
        };
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or(io::ErrorKind::InvalidData)?;
        let frame = json!({"launchRequest": request, "requestId": self.sequence.to_string()});
        if serde_json::to_vec(&frame)?.len() + 1 > super::MAX_COMMAND {
            return Ok(None);
        }
        self.pending = Some((start + LAUNCH_DEADLINE, stream));
        Ok(Some(frame))
    }

    pub(super) fn respond(&mut self, sequence: u64, reply: &Value) -> bool {
        if self.sequence != sequence {
            return false;
        }
        let Some((deadline, mut stream)) = self.pending.take() else {
            return false;
        };
        if reply.is_null() || Instant::now() >= deadline {
            return false;
        }
        let Ok(mut line) = serde_json::to_vec(reply) else {
            return false;
        };
        line.push(b'\n');
        line.len() <= super::MAX_COMMAND
            && stream
                .write_all_before(&line, deadline.min(Instant::now() + IO_SLICE))
                .is_ok()
    }
}

impl Drop for LaunchListener {
    fn drop(&mut self) {
        local_socket::remove_private(&self.path, self.identity);
    }
}
