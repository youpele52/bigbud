use crate::TransferError;

pub const MIN_BLOCK_SIZE: usize = 2 * 1024;
pub const MAX_BLOCK_SIZE: usize = 256 * 1024;
const KIB: u64 = 1024;

/// Chooses the rsync-style square-root block size, rounded up to a KiB.
pub fn block_size(file_len: u64) -> usize {
    if file_len == 0 {
        return 0;
    }
    let root = ceil_sqrt(file_len);
    let rounded = root.saturating_add(KIB - 1) / KIB * KIB;
    rounded.clamp(MIN_BLOCK_SIZE as u64, MAX_BLOCK_SIZE as u64) as usize
}

fn ceil_sqrt(value: u64) -> u64 {
    let mut low = 1u64;
    let mut high = 1u64 << 32;
    while low < high {
        let middle = low + (high - low) / 2;
        if u128::from(middle) * u128::from(middle) >= u128::from(value) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    low
}

pub(crate) fn validate_block_size(size: usize) -> Result<(), TransferError> {
    if !(MIN_BLOCK_SIZE..=MAX_BLOCK_SIZE).contains(&size) || !size.is_multiple_of(KIB as usize) {
        return Err(TransferError::InvalidBlockSize(size));
    }
    Ok(())
}
