//! Continuing a live spool after an in-place host upgrade: the PTY kept running, so its
//! recorded output is still complete and must be neither deleted nor marked `lost`.

use std::fs::{self, File};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use super::errors::SpoolError;
use super::layout::{self, META_FILE, SEGMENT_FILES};
use super::meta::{SpoolMeta, SpoolState};
use super::segment;
use super::store::SpoolStore;
use super::writer::{SpoolWriter, WriterShared};
use super::writer_thread::WriterThread;

struct Segment {
    file: File,
    length: u64,
    last_sequence: Option<u64>,
}

fn open(path: &std::path::Path) -> Result<Segment, SpoolError> {
    let file = layout::open_segment(path)?;
    let length = file.metadata()?.len();
    let chunks = segment::read(path, length)?;
    let decoded = chunks.iter().fold(0_u64, |total, chunk| {
        total.saturating_add(segment::encoded_len(chunk.bytes.len()) as u64)
    });
    // The previous program flushed before it stepped aside; a torn record means it did not.
    if decoded != length {
        return Err(SpoolError::Corrupt);
    }
    Ok(Segment {
        file,
        length,
        last_sequence: chunks.last().map(|chunk| chunk.sequence),
    })
}

impl SpoolStore {
    /// Appends to the spool the previous program of this host was writing. `through_sequence`
    /// is the newest output chunk that program recorded; a spool that ends elsewhere has a gap.
    pub fn adopt_writer(
        &self,
        pty_id: &str,
        through_sequence: u64,
    ) -> Result<SpoolWriter, SpoolError> {
        layout::validate_pty_id(pty_id)?;
        let (dir_name, dir) = self.dir_for(pty_id);
        layout::ensure_private_directory(&dir)?;
        let meta = SpoolMeta::load(&dir.join(META_FILE))?;
        if meta.pty_id != pty_id || meta.state != SpoolState::Live {
            return Err(SpoolError::Unknown);
        }
        for entry in fs::read_dir(&dir)? {
            let path = entry?.path();
            if layout::is_temp_file(&path) {
                layout::remove_if_present(&path)?;
            }
        }
        let [first, second] = SEGMENT_FILES;
        let segments = [open(&dir.join(first))?, open(&dir.join(second))?];
        let [first, second] = &segments;
        let active = usize::from(second.last_sequence > first.last_sequence);
        let newest = first.last_sequence.max(second.last_sequence);
        // Empty chunks are never recorded, and a rotation or shrink may leave nothing.
        let known = newest
            .max(meta.checkpoint_through)
            .max(meta.discarded_through)
            .unwrap_or(0);
        if !meta.degraded && known != through_sequence {
            return Err(SpoolError::Corrupt);
        }
        let uncovered = newest > meta.checkpoint_through;
        let shared = WriterShared {
            degraded: AtomicBool::new(meta.degraded),
            checkpoint_wanted: AtomicBool::new(uncovered),
            output_since_checkpoint: AtomicBool::new(uncovered),
            ..WriterShared::new()
        };
        let [first, second] = segments;
        let active_len = if active == 1 {
            second.length
        } else {
            first.length
        };
        let limits = self.inner.limits;
        let thread = WriterThread {
            dir,
            limits,
            shared: Arc::new(shared),
            meta,
            last_sequence: [first.last_sequence, second.last_sequence],
            segments: [first.file, second.file],
            active,
            active_len,
            pending: Vec::with_capacity(limits.buffer_bytes),
            half_requested: active_len >= limits.segment_bytes / 2,
            last_flush: Instant::now(),
        };
        self.start_writer(pty_id, dir_name, thread, through_sequence.saturating_add(1))
    }
}
