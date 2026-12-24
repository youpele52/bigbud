use prost::Message;
use std::io::{self, Read, Write};

pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

#[derive(Clone, PartialEq, Message)]
pub struct Envelope {
    #[prost(string, tag = "1")]
    pub json: String,
}

#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("stdio frame was truncated")]
    Truncated,
    #[error("stdio frame length is invalid")]
    InvalidLength,
    #[error("stdio frame is not a valid envelope")]
    InvalidEnvelope,
    #[error("stdio I/O failed")]
    Io(#[from] io::Error),
}

pub fn read_envelope(reader: &mut impl Read) -> Result<Option<Envelope>, FrameError> {
    let mut length = [0_u8; 4];
    let mut filled = 0;
    while filled < length.len() {
        match reader.read(length.get_mut(filled..).ok_or(FrameError::InvalidLength)?) {
            Ok(0) if filled == 0 => return Ok(None),
            Ok(0) => return Err(FrameError::Truncated),
            Ok(read) => filled += read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(FrameError::Io(error)),
        }
    }

    let frame_len = u32::from_le_bytes(length) as usize;
    if frame_len == 0 || frame_len > MAX_FRAME_BYTES {
        return Err(FrameError::InvalidLength);
    }
    let mut bytes = vec![0_u8; frame_len];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| match error.kind() {
            io::ErrorKind::UnexpectedEof => FrameError::Truncated,
            _ => FrameError::Io(error),
        })?;
    Envelope::decode(bytes.as_slice())
        .map(Some)
        .map_err(|_| FrameError::InvalidEnvelope)
}

pub fn write_envelope(writer: &mut impl Write, envelope: &Envelope) -> Result<(), FrameError> {
    let encoded_len = envelope.encoded_len();
    if encoded_len == 0 || encoded_len > MAX_FRAME_BYTES {
        return Err(FrameError::InvalidLength);
    }
    let frame_len = u32::try_from(encoded_len).map_err(|_| FrameError::InvalidLength)?;
    let bytes = envelope.encode_to_vec();
    writer.write_all(&frame_len.to_le_bytes())?;
    writer.write_all(&bytes)?;
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_length_prefixed_envelope() {
        let source = Envelope {
            json: r#"{"type":"hello","version":1}"#.to_owned(),
        };
        let mut bytes = Vec::new();
        assert!(write_envelope(&mut bytes, &source).is_ok());
        assert_eq!(
            bytes,
            b"\x1e\0\0\0\x0a\x1c{\"type\":\"hello\",\"version\":1}"
        );
        let mut input = bytes.as_slice();
        assert!(matches!(read_envelope(&mut input),Ok(Some(decoded)) if decoded==source));
        assert!(matches!(read_envelope(&mut input), Ok(None)));
    }

    #[test]
    fn rejects_empty_oversized_truncated_and_invalid_protobuf_frames() {
        assert!(matches!(
            read_envelope(&mut &0_u32.to_le_bytes()[..]),
            Err(FrameError::InvalidLength)
        ));
        let too_large = 1_048_577_u32.to_le_bytes();
        assert!(matches!(
            read_envelope(&mut &too_large[..]),
            Err(FrameError::InvalidLength)
        ));
        assert!(matches!(
            read_envelope(&mut &2_u32.to_le_bytes()[..]),
            Err(FrameError::Truncated)
        ));
        let mut invalid = 1_u32.to_le_bytes().to_vec();
        invalid.push(0xff);
        let mut input = invalid.as_slice();
        assert!(matches!(
            read_envelope(&mut input),
            Err(FrameError::InvalidEnvelope)
        ));
    }
}
