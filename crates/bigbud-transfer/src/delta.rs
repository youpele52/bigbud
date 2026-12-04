use std::io::{self, BufReader, Read};

use sha2::{Digest, Sha256};

use crate::{
    BlockIndex, Signature, TransferError, block::validate_block_size, rolling::roll,
    signature::strong_hash_parts,
};

#[path = "delta.window.rs"]
mod window;
use window::RingWindow;

pub const MAX_LITERAL_BYTES: usize = 256 * 1024;
pub const MAX_DELTA_BATCH_BYTES: usize = 768 * 1024;
const BATCH_HEADER_RESERVE: usize = 64;
const OP_OVERHEAD_RESERVE: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeltaOp {
    Copy { block: u32, count: u32 },
    Literal(Vec<u8>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeltaBatch {
    pub ops: Vec<DeltaOp>,
    /// Conservative encoded-size bound, including frame/message overhead.
    pub encoded_size: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeltaGeneration {
    pub source_sha256: [u8; 32],
    pub literal_bytes: u64,
    pub matched_bytes: u64,
    pub source_changed: bool,
}

pub struct DeltaGenerator;

impl DeltaGenerator {
    /// Produces bounded batches while hashing the source in its original byte order.
    pub fn generate<R, F>(
        source: R,
        source_len: u64,
        signature: &Signature,
        mut emit: F,
    ) -> Result<DeltaGeneration, TransferError>
    where
        R: Read,
        F: FnMut(DeltaBatch) -> Result<(), TransferError>,
    {
        validate_signature(signature)?;
        let mut reader = BufReader::new(source);
        let mut hasher = Sha256::new();
        let mut emitter = BatchEmitter::new(&mut emit);
        let mut literal = Vec::with_capacity(MAX_LITERAL_BYTES);
        let mut literal_bytes = 0u64;
        let mut matched_bytes = 0u64;

        if signature.blocks.is_empty() {
            stream_literals(
                &mut reader,
                source_len,
                &mut hasher,
                &mut literal,
                &mut literal_bytes,
                &mut emitter,
            )?;
        } else {
            validate_block_size(signature.block_size)?;
            let mut output = ScanOutput {
                hasher: &mut hasher,
                literal: &mut literal,
                literal_bytes: &mut literal_bytes,
                matched_bytes: &mut matched_bytes,
                emitter: &mut emitter,
            };
            scan_source(&mut reader, source_len, signature, &mut output)?;
        }
        flush_literal(&mut literal, &mut hasher, &mut emitter)?;
        emitter.flush()?;
        let source_changed = has_trailing_byte(&mut reader)?;
        Ok(DeltaGeneration {
            source_sha256: finalize_sha256(hasher),
            literal_bytes,
            matched_bytes,
            source_changed,
        })
    }
}

fn validate_signature(signature: &Signature) -> Result<(), TransferError> {
    if signature.file_len == 0 {
        return if signature.blocks.is_empty() && signature.block_size == 0 {
            Ok(())
        } else {
            Err(TransferError::InvalidSignature)
        };
    }
    validate_block_size(signature.block_size)?;
    let expected_count = signature.file_len.div_ceil(signature.block_size as u64);
    if expected_count != signature.blocks.len() as u64 {
        return Err(TransferError::InvalidSignature);
    }
    let mut total = 0u64;
    for (index, block) in signature.blocks.iter().enumerate() {
        let expected_len = if index + 1 == signature.blocks.len() {
            (signature.file_len - total) as usize
        } else {
            signature.block_size
        };
        if block.len != expected_len {
            return Err(TransferError::InvalidSignature);
        }
        total = total.saturating_add(block.len as u64);
    }
    if total != signature.file_len {
        return Err(TransferError::InvalidSignature);
    }
    Ok(())
}

struct ScanOutput<'a, 'b, F>
where
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    hasher: &'a mut Sha256,
    literal: &'a mut Vec<u8>,
    literal_bytes: &'a mut u64,
    matched_bytes: &'a mut u64,
    emitter: &'a mut BatchEmitter<'b, F>,
}

fn scan_source<R, F>(
    reader: &mut R,
    source_len: u64,
    signature: &Signature,
    output: &mut ScanOutput<'_, '_, F>,
) -> Result<(), TransferError>
where
    R: Read,
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    let index = BlockIndex::new(signature);
    let first_len = usize::try_from(source_len.min(signature.block_size as u64))
        .map_err(|_| TransferError::InvalidSignature)?;
    let mut window = RingWindow::read(reader, signature.block_size, first_len)?;
    let mut loaded = first_len as u64;
    let mut consumed = 0u64;
    let mut weak = window.weak();

    while !window.is_empty() {
        let (first, second) = window.slices();
        let matched = if index.candidate_count(weak) == 0 {
            None
        } else {
            index.find_hashes(
                weak,
                strong_hash_parts(first, second),
                window.len(),
                signature,
            )
        };
        if let Some(block) = matched {
            flush_literal(output.literal, output.hasher, output.emitter)?;
            let block = u32::try_from(block).map_err(|_| TransferError::InvalidSignature)?;
            output
                .emitter
                .push(DeltaOp::Copy { block, count: 1 }, OP_OVERHEAD_RESERVE + 8)?;
            output.hasher.update(first);
            output.hasher.update(second);
            let matched_len = window.len() as u64;
            *output.matched_bytes = (*output.matched_bytes).saturating_add(matched_len);
            consumed = consumed.saturating_add(matched_len);
            window.clear();
            let next_len =
                usize::try_from((source_len - consumed).min(signature.block_size as u64))
                    .map_err(|_| TransferError::InvalidSignature)?;
            window.fill(reader, next_len)?;
            loaded = consumed.saturating_add(next_len as u64);
            weak = window.weak();
            continue;
        }

        let outgoing = window.pop_front().ok_or(TransferError::InvalidSignature)?;
        output.literal.push(outgoing);
        *output.literal_bytes = (*output.literal_bytes).saturating_add(1);
        consumed = consumed.saturating_add(1);
        if output.literal.len() == MAX_LITERAL_BYTES {
            flush_literal(output.literal, output.hasher, output.emitter)?;
        }
        if loaded < source_len {
            let incoming = read_one(reader)?;
            window.push_back(incoming)?;
            loaded = loaded.saturating_add(1);
            weak = roll(weak, outgoing, incoming, window.len());
        } else {
            weak = window.weak();
        }
    }
    if consumed != source_len {
        return Err(TransferError::SourceChanged);
    }
    Ok(())
}

fn stream_literals<R, F>(
    reader: &mut R,
    source_len: u64,
    hasher: &mut Sha256,
    literal: &mut Vec<u8>,
    literal_bytes: &mut u64,
    emitter: &mut BatchEmitter<'_, F>,
) -> Result<(), TransferError>
where
    R: Read,
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    let mut remaining = source_len;
    while remaining > 0 {
        let amount = usize::try_from(remaining.min(MAX_LITERAL_BYTES as u64))
            .map_err(|_| TransferError::InvalidSignature)?;
        literal.resize(amount, 0);
        read_exact_or_changed(reader, literal)?;
        *literal_bytes = literal_bytes.saturating_add(amount as u64);
        remaining -= amount as u64;
        flush_literal(literal, hasher, emitter)?;
    }
    Ok(())
}

fn flush_literal<F>(
    literal: &mut Vec<u8>,
    hasher: &mut Sha256,
    emitter: &mut BatchEmitter<'_, F>,
) -> Result<(), TransferError>
where
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    if literal.is_empty() {
        return Ok(());
    }
    hasher.update(literal.as_slice());
    let bytes = std::mem::take(literal);
    let estimate = bytes.len().saturating_add(OP_OVERHEAD_RESERVE);
    emitter.push(DeltaOp::Literal(bytes), estimate)?;
    literal.reserve(MAX_LITERAL_BYTES);
    Ok(())
}

fn read_one<R: Read>(reader: &mut R) -> Result<u8, TransferError> {
    let mut byte = [0u8; 1];
    read_exact_or_changed(reader, &mut byte)?;
    byte.first().copied().ok_or(TransferError::SourceChanged)
}

fn read_exact_or_changed<R: Read>(
    reader: &mut R,
    mut bytes: &mut [u8],
) -> Result<(), TransferError> {
    while !bytes.is_empty() {
        match reader.read(bytes) {
            Ok(0) => return Err(TransferError::SourceChanged),
            Ok(read) => {
                let (_, remaining) = bytes.split_at_mut(read);
                bytes = remaining;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(TransferError::Io(error)),
        }
    }
    Ok(())
}

fn has_trailing_byte<R: Read>(reader: &mut R) -> Result<bool, TransferError> {
    let mut trailing = [0u8; 1];
    loop {
        match reader.read(&mut trailing) {
            Ok(read) => return Ok(read != 0),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(TransferError::Io(error)),
        }
    }
}

fn finalize_sha256(hasher: Sha256) -> [u8; 32] {
    let digest = hasher.finalize();
    let mut output = [0u8; 32];
    for (destination, source) in output.iter_mut().zip(digest.iter()) {
        *destination = *source;
    }
    output
}

struct BatchEmitter<'a, F>
where
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    callback: &'a mut F,
    ops: Vec<DeltaOp>,
    encoded_size: usize,
}

impl<'a, F> BatchEmitter<'a, F>
where
    F: FnMut(DeltaBatch) -> Result<(), TransferError>,
{
    fn new(callback: &'a mut F) -> Self {
        Self {
            callback,
            ops: Vec::new(),
            encoded_size: BATCH_HEADER_RESERVE,
        }
    }

    fn push(&mut self, op: DeltaOp, estimate: usize) -> Result<(), TransferError> {
        if estimate.saturating_add(BATCH_HEADER_RESERVE) > MAX_DELTA_BATCH_BYTES {
            return Err(TransferError::InvalidOperation);
        }
        if self.encoded_size.saturating_add(estimate) > MAX_DELTA_BATCH_BYTES {
            self.flush()?;
        }
        self.encoded_size = self.encoded_size.saturating_add(estimate);
        self.ops.push(op);
        Ok(())
    }

    fn flush(&mut self) -> Result<(), TransferError> {
        if self.ops.is_empty() {
            return Ok(());
        }
        let batch = DeltaBatch {
            ops: std::mem::take(&mut self.ops),
            encoded_size: self.encoded_size,
        };
        self.encoded_size = BATCH_HEADER_RESERVE;
        (self.callback)(batch)
    }
}
