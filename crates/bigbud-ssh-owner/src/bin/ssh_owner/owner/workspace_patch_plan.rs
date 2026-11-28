//! E4c patch saves over Direct SSH: which copies the next compose step makes, and the lock name.

use bigbud_remote_agent::workspace::PatchBinding;
use sha2::{Digest, Sha256};

use crate::transport::workspace::patch_recipe::{COMPOSE_STEP_BYTES, COMPOSE_STEP_OPS, Copy};

/// The result's stretches in order: base before each edit, the edit's inserted bytes, and the
/// base after the last edit (deleted ranges are simply not copied).
fn stretches(binding: &PatchBinding) -> Vec<Copy> {
    let mut stretches = Vec::with_capacity(binding.edits.len() * 2 + 1);
    let mut push = |from_base, start, length| {
        if length > 0 {
            stretches.push(Copy {
                from_base,
                start,
                length,
            });
        }
    };
    let (mut base, mut inserted) = (0u64, 0u64);
    for edit in &binding.edits {
        push(true, base, edit.offset - base);
        push(false, inserted, edit.insert_length);
        base = edit.offset + edit.delete_length;
        inserted += edit.insert_length;
    }
    push(true, base, binding.base_size - base);
    stretches
}

/// The copies of the next compose step from `cursor` (stretch index, bytes into it): at most
/// `COMPOSE_STEP_BYTES` and `COMPOSE_STEP_OPS`. Returns them, the cursor after them and their
/// total length.
pub(super) fn plan_copies(
    binding: &PatchBinding,
    cursor: (usize, u64),
) -> (Vec<Copy>, (usize, u64), u64) {
    let stretches = stretches(binding);
    let (mut index, mut within) = cursor;
    let mut copies = Vec::new();
    let mut total = 0u64;
    while let Some(stretch) = stretches.get(index) {
        if copies.len() >= COMPOSE_STEP_OPS || total >= COMPOSE_STEP_BYTES {
            break;
        }
        let length = (stretch.length - within).min(COMPOSE_STEP_BYTES - total);
        copies.push(Copy {
            from_base: stretch.from_base,
            start: stretch.start + within,
            length,
        });
        total += length;
        within += length;
        if within == stretch.length {
            index += 1;
            within = 0;
        }
    }
    (copies, (index, within), total)
}

/// `.bigbud-lock-<sha256>` beside the target, as the guarded recipe names it for ASCII names
/// (lowercased, so case variants share one lock on case-insensitive filesystems). Other names
/// use their Unicode lowercase; the guarded recipe also NFD-normalises those.
pub(super) fn lock_name(relative_path: &str) -> String {
    let leaf = relative_path.rsplit('/').next().unwrap_or(relative_path);
    let key = if leaf.is_ascii() {
        leaf.to_ascii_lowercase()
    } else {
        leaf.to_lowercase()
    };
    let digest = Sha256::digest(key.as_bytes());
    format!(
        ".bigbud-lock-{}",
        digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}
