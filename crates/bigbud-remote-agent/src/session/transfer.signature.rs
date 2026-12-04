use bigbud_protocol::v1;
use bigbud_transfer::{Signature, SignatureBlock, block_size};

const MAX_SIGNATURE_BYTES: usize = 16 * 1024 * 1024;
pub(super) const SIGNATURE_FRAME_BYTES: usize = 64 * 1024;
const STRONG_HASH_BYTES: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct SignatureParams {
    pub block_size: usize,
    pub blocks: usize,
}

/// Returns `None` when signatures are inapplicable or exceed the bounded allocation budget.
pub(super) fn signature_params(file_len: u64) -> Option<SignatureParams> {
    let block_size = block_size(file_len);
    if file_len == 0 {
        return None;
    }
    let blocks = usize::try_from(file_len.div_ceil(block_size as u64)).ok()?;
    let bytes = blocks.checked_mul(STRONG_HASH_BYTES + std::mem::size_of::<u32>())?;
    (bytes <= MAX_SIGNATURE_BYTES).then_some(SignatureParams { block_size, blocks })
}

pub(super) fn signature_frames(
    transfer_id: &[u8; 16],
    index: u32,
    signature: &Signature,
) -> Result<Vec<v1::TransferSignature>, &'static str> {
    let params = signature_params(signature.file_len).ok_or("signature exceeds budget")?;
    validate_signature(signature, params)?;
    let blocks_per_frame = ((SIGNATURE_FRAME_BYTES - 64) / (STRONG_HASH_BYTES + 4)).max(1);
    let mut frames = Vec::with_capacity(signature.blocks.len().div_ceil(blocks_per_frame));
    for (seq, chunk) in signature.blocks.chunks(blocks_per_frame).enumerate() {
        let mut strong = Vec::with_capacity(chunk.len() * STRONG_HASH_BYTES);
        for block in chunk {
            strong.extend_from_slice(&block.strong);
        }
        frames.push(v1::TransferSignature {
            transfer_id: transfer_id.to_vec(),
            index,
            seq: u32::try_from(seq).map_err(|_| "too many frames")?,
            weak: chunk.iter().map(|block| block.weak).collect(),
            strong,
            last: (seq + 1) * blocks_per_frame >= signature.blocks.len(),
        });
    }
    Ok(frames)
}

fn validate_signature(signature: &Signature, params: SignatureParams) -> Result<(), &'static str> {
    if signature.block_size != params.block_size || signature.blocks.len() != params.blocks {
        return Err("signature dimensions mismatch");
    }
    for (index, block) in signature.blocks.iter().enumerate() {
        let expected =
            (signature.file_len as usize - index * params.block_size).min(params.block_size);
        if block.len != expected {
            return Err("signature block length mismatch");
        }
    }
    Ok(())
}

pub(crate) struct SignatureAccumulator {
    transfer_id: [u8; 16],
    index: u32,
    file_len: u64,
    params: SignatureParams,
    next_seq: u32,
    blocks: Vec<SignatureBlock>,
    done: bool,
}

impl SignatureAccumulator {
    pub(super) fn new(transfer_id: [u8; 16], index: u32, file_len: u64) -> Option<Self> {
        let params = signature_params(file_len)?;
        Some(Self {
            transfer_id,
            index,
            file_len,
            params,
            next_seq: 0,
            blocks: Vec::with_capacity(params.blocks),
            done: false,
        })
    }

    pub(super) fn push(
        &mut self,
        frame: v1::TransferSignature,
    ) -> Result<Option<Signature>, &'static str> {
        if self.done || frame.transfer_id != self.transfer_id || frame.index != self.index {
            return Err("signature identity mismatch");
        }
        if frame.seq != self.next_seq
            || frame.weak.is_empty()
            || frame.strong.len() != frame.weak.len() * STRONG_HASH_BYTES
            || frame.strong.len() + frame.weak.len() * 4 > SIGNATURE_FRAME_BYTES
            || self.blocks.len() + frame.weak.len() > self.params.blocks
        {
            return Err("invalid signature frame");
        }
        let expected_last = self.blocks.len() + frame.weak.len() == self.params.blocks;
        if frame.last != expected_last {
            return Err("signature last flag mismatch");
        }
        for (offset, weak) in frame.weak.into_iter().enumerate() {
            let block_index = self.blocks.len();
            let start = offset * STRONG_HASH_BYTES;
            let end = start + STRONG_HASH_BYTES;
            let bytes = frame
                .strong
                .get(start..end)
                .ok_or("signature hash slice is truncated")?;
            let mut strong = [0; STRONG_HASH_BYTES];
            strong.copy_from_slice(bytes);
            let len = (self.file_len as usize - block_index * self.params.block_size)
                .min(self.params.block_size);
            self.blocks.push(SignatureBlock { weak, strong, len });
        }
        self.next_seq += 1;
        if !expected_last {
            return Ok(None);
        }
        self.done = true;
        Ok(Some(Signature {
            block_size: self.params.block_size,
            file_len: self.file_len,
            blocks: std::mem::take(&mut self.blocks),
        }))
    }
}

#[cfg(test)]
#[path = "transfer.signature.tests.rs"]
mod tests;
