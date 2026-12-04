use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static RECEIVER_UMASK: OnceLock<u32> = OnceLock::new();

/// Capture the inherited process umask before the agent starts concurrent work.
pub fn initialize_receiver_umask() {
    let _ = RECEIVER_UMASK.get_or_init(read_process_umask);
}

fn read_process_umask() -> u32 {
    // SAFETY: main calls this once before starting session/runtime workers; restore immediately.
    let mask = unsafe { libc::umask(0) } as u32;
    // SAFETY: paired with the preceding read, before any concurrent work starts.
    unsafe { libc::umask(mask as libc::mode_t) };
    mask
}

pub fn receiver_file_mode(source_mode: u32, umask: u32) -> u32 {
    (source_mode & 0o777) & !(umask & 0o022)
}

pub(crate) fn effective_receiver_file_mode(source_mode: u32) -> u32 {
    let umask = RECEIVER_UMASK.get().copied().unwrap_or(0);
    receiver_file_mode(source_mode, umask)
}

pub fn system_time_from_unix_nanos(nanos: i64) -> Option<SystemTime> {
    let magnitude = nanos.unsigned_abs();
    let duration = Duration::new(
        magnitude / 1_000_000_000,
        (magnitude % 1_000_000_000) as u32,
    );
    if nanos < 0 {
        UNIX_EPOCH.checked_sub(duration)
    } else {
        UNIX_EPOCH.checked_add(duration)
    }
}

#[cfg(test)]
mod tests {
    use super::receiver_file_mode;

    #[test]
    fn receiver_mode_keeps_permission_bits_and_masks_only_group_other_write() {
        assert_eq!(receiver_file_mode(0o7777, 0o022), 0o755);
        assert_eq!(receiver_file_mode(0o7777, 0o002), 0o775);
        assert_eq!(receiver_file_mode(0o6750, 0o777), 0o750);
    }
}
