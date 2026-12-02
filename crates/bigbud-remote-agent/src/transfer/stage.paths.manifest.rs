use std::io::{self, Read, Write};

use bigbud_transfer::{Entry, EntryKind, EntrySkip};

pub(super) const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_FIELD_BYTES: usize = bigbud_protocol::DEFAULT_MAX_FRAME_BYTES;

pub(super) fn write_entries(mut writer: impl Write, entries: &[Entry]) -> io::Result<()> {
    let mut total = 0u64;
    for entry in entries {
        let target = entry.link_target.as_deref().unwrap_or_default();
        let path = &entry.relative_path;
        if path.len() > MAX_FIELD_BYTES || target.len() > MAX_FIELD_BYTES {
            return Err(invalid());
        }
        total += 30 + path.len() as u64 + target.len() as u64;
        if total > MAX_BYTES {
            return Err(invalid());
        }
        writer.write_all(&[entry.kind as u8, entry.skip as u8])?;
        writer.write_all(&entry.size.to_be_bytes())?;
        writer.write_all(&entry.mode.to_be_bytes())?;
        writer.write_all(&entry.mtime_ns.to_be_bytes())?;
        for field in [path.as_slice(), target] {
            writer.write_all(&(field.len() as u32).to_be_bytes())?;
            writer.write_all(field)?;
        }
    }
    writer.flush()
}

pub(super) fn read_entries(mut reader: impl Read, count: usize) -> io::Result<Vec<Entry>> {
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let [kind, skip] = read_array(&mut reader)?;
        let kind = match kind {
            1 => EntryKind::File,
            2 => EntryKind::Directory,
            3 => EntryKind::Symlink,
            _ => return Err(invalid()),
        };
        let skip = match skip {
            0 => EntrySkip::None,
            1 => EntrySkip::SpecialFile,
            2 => EntrySkip::UnsafeSymlink,
            3 => EntrySkip::Unreadable,
            _ => return Err(invalid()),
        };
        let size = u64::from_be_bytes(read_array(&mut reader)?);
        let mode = u32::from_be_bytes(read_array(&mut reader)?);
        let mtime_ns = i64::from_be_bytes(read_array(&mut reader)?);
        let relative_path = field(&mut reader)?;
        let target = field(&mut reader)?;
        if mode & !0o777 != 0
            || (kind != EntryKind::File && size != 0)
            || (kind != EntryKind::Symlink && !target.is_empty())
            || (kind == EntryKind::Symlink
                && skip == EntrySkip::None
                && !bigbud_transfer::keep_link(&relative_path, &target))
        {
            return Err(invalid());
        }
        entries.push(Entry {
            relative_path,
            kind,
            skip,
            size,
            mode,
            mtime_ns,
            link_target: (!target.is_empty()).then_some(target),
        });
    }
    if reader.read(&mut [0u8; 1])? != 0 {
        return Err(invalid());
    }
    Ok(entries)
}

fn field(reader: &mut impl Read) -> io::Result<Vec<u8>> {
    let len = u32::from_be_bytes(read_array(reader)?) as usize;
    if len > MAX_FIELD_BYTES {
        return Err(invalid());
    }
    let mut bytes = vec![0; len];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn read_array<const N: usize>(reader: &mut impl Read) -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid transfer recovery manifest",
    )
}
