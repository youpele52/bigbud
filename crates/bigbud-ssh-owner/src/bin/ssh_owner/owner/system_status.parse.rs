//! Typed, bounded parse of the W7 recipe's sectioned output (Reply 101).
//!
//! Each `###NAME###` marker line opens a section that runs to the next marker;
//! a section's text is trimmed and a repeated marker replaces the earlier one.
//! Malformed rows are skipped rather than guessed. Rates and CPU usage need two
//! samples, so they stay with the consumer; only raw counters are returned.

use std::collections::HashMap;

use crate::v1::{
    SystemStatusCore, SystemStatusCpu, SystemStatusFilesystem, SystemStatusInterface,
    SystemStatusProcess, SystemStatusSample, SystemStatusTemperature,
};

/// Cores, filesystems, interfaces and temperature lines kept per sample.
const MAX_LISTED: usize = 64;
const MAX_PROCESSES: usize = 1_000;
/// Every size and counter stays an exact JavaScript number.
const MAX_SAFE: u64 = (1 << 53) - 1;
const MAX_LABEL_BYTES: usize = 256;
const MAX_PATH_BYTES: usize = 1024;
const MAX_NAME_BYTES: usize = 64;
const MAX_STATUS_BYTES: usize = 16;

/// The typed sample, or `None` when the run is incomplete (no END, CPU or MEM
/// section). A non-Linux OS yields only its name; the consumer refuses it.
pub(super) fn parse_sample(text: &str) -> Option<SystemStatusSample> {
    let sections = sections(text);
    let section = |name: &str| sections.get(name).copied();
    if ["END", "CPU", "MEM"]
        .iter()
        .any(|name| !sections.contains_key(name))
    {
        return None;
    }
    let os_name = bounded(section("OS").unwrap_or(""), MAX_LABEL_BYTES);
    if os_name != "Linux" {
        return Some(SystemStatusSample {
            os_name,
            ..SystemStatusSample::default()
        });
    }
    let cpu = section("CPU").unwrap_or("");
    let mem = memory(section("MEM").unwrap_or(""));
    let (filesystems, filesystems_truncated) = filesystems(section("DF").unwrap_or(""));
    let (interfaces, interfaces_truncated) = interfaces(section("NET").unwrap_or(""));
    let (processes, processes_truncated) = processes(section("PROCESS").unwrap_or(""));
    Some(SystemStatusSample {
        os_name,
        hostname: section("HOST").map(|text| bounded(text, MAX_LABEL_BYTES)),
        architecture: section("ARCH").map(|text| bounded(text, MAX_LABEL_BYTES)),
        kernel: section("KERNEL")
            .filter(|text| !text.is_empty())
            .map(|text| bounded(text, MAX_LABEL_BYTES)),
        cpu: cpu.split('\n').next().and_then(counters),
        cores: cores(cpu),
        memory_total_bytes: mem.get("MemTotal").copied(),
        memory_available_bytes: mem.get("MemAvailable").copied(),
        swap_total_bytes: mem.get("SwapTotal").copied(),
        swap_free_bytes: mem.get("SwapFree").copied(),
        uptime_centiseconds: section("UPTIME")
            .and_then(|text| text.split_whitespace().next())
            .and_then(hundredths),
        filesystems,
        filesystems_truncated,
        interfaces,
        interfaces_truncated,
        processes,
        processes_truncated,
        temperatures: temperatures(section("TEMP").unwrap_or("")),
    })
}

/// Trimmed section text by marker name; a later repeat replaces an earlier one.
fn sections(text: &str) -> HashMap<&str, &str> {
    let mut found = HashMap::new();
    let mut open: Option<(&str, usize)> = None;
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        let bare = line.strip_suffix('\n').unwrap_or(line);
        let bare = bare.strip_suffix('\r').unwrap_or(bare);
        let Some(name) = marker(bare) else { continue };
        if let Some((previous, from)) = open {
            found.insert(previous, text.get(from..start).unwrap_or("").trim());
        }
        open = Some((name, offset));
    }
    if let Some((previous, from)) = open {
        found.insert(previous, text.get(from..).unwrap_or("").trim());
    }
    found
}

fn marker(line: &str) -> Option<&str> {
    let name = line.strip_prefix("###")?.strip_suffix("###")?;
    (!name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit()))
    .then_some(name)
}

/// At most `limit` bytes, cut on a character boundary.
fn bounded(text: &str, limit: usize) -> String {
    let mut end = text.len().min(limit);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.get(..end).unwrap_or("").to_owned()
}

fn digits(text: &str) -> Option<u64> {
    (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
        .filter(|value| *value <= MAX_SAFE)
}

fn kib(text: &str) -> Option<u64> {
    digits(text)?
        .checked_mul(1024)
        .filter(|value| *value <= MAX_SAFE)
}

/// A non-negative decimal times 100, rounded; exact for up to two decimals.
fn hundredths(text: &str) -> Option<u64> {
    let value = text.parse::<f64>().ok()?;
    let scaled = (value * 100.0).round();
    (value.is_finite() && value >= 0.0 && scaled <= MAX_SAFE as f64).then_some(scaled as u64)
}

/// The first whitespace-separated token and the rest, trimmed at its start.
fn token(text: &str) -> Option<(&str, &str)> {
    let (first, rest) = text.split_at_checked(text.find(char::is_whitespace)?)?;
    Some((first, rest.trim_start()))
}

/// `cpu` or `cpuN` followed by at least five counters.
fn counters(line: &str) -> Option<SystemStatusCpu> {
    let mut fields = line.split_whitespace();
    let suffix = fields.next()?.strip_prefix("cpu")?;
    if !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let values = fields.map(digits).collect::<Option<Vec<_>>>()?;
    if values.len() < 5 {
        return None;
    }
    let total = values
        .iter()
        .try_fold(0_u64, |sum, value| sum.checked_add(*value))
        .filter(|total| *total <= MAX_SAFE)?;
    let idle = values.get(3)? + values.get(4)?;
    Some(SystemStatusCpu { total, idle })
}

/// Every `cpuN` line in order, so two samples pair by position.
fn cores(section: &str) -> Vec<SystemStatusCore> {
    section
        .split('\n')
        .filter(|line| {
            line.strip_prefix("cpu").is_some_and(|rest| {
                let number = rest.trim_start_matches(|c: char| c.is_ascii_digit());
                number.len() < rest.len() && number.starts_with(char::is_whitespace)
            })
        })
        .take(MAX_LISTED)
        .map(|line| SystemStatusCore {
            name: bounded(line.split_whitespace().next().unwrap_or(""), MAX_NAME_BYTES),
            counters: counters(line),
        })
        .collect()
}

/// `Key:   123 kB` rows in bytes; a later row replaces an earlier one.
fn memory(section: &str) -> HashMap<&str, u64> {
    section
        .split('\n')
        .filter_map(|line| {
            let (key, rest) = line.trim().split_once(':')?;
            let valid_key = !key.is_empty()
                && key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
            let (amount, unit) = token(rest.strip_prefix(char::is_whitespace)?.trim_start())?;
            (valid_key && unit == "kB").then_some((key, kib(amount)?))
        })
        .collect()
}

fn filesystem(line: &str) -> Option<SystemStatusFilesystem> {
    let (filesystem, rest) = token(line.trim())?;
    let (total, rest) = token(rest)?;
    let (used, rest) = token(rest)?;
    let (free, rest) = token(rest)?;
    let (capacity, mount) = token(rest)?;
    digits(capacity.strip_suffix('%')?)?;
    if filesystem.len() > MAX_PATH_BYTES || mount.len() > MAX_PATH_BYTES {
        return None;
    }
    Some(SystemStatusFilesystem {
        filesystem: filesystem.to_owned(),
        mount: mount.to_owned(),
        total_bytes: kib(total)?,
        used_bytes: kib(used)?,
        free_bytes: kib(free)?,
    })
}

/// `df -Pk` rows after the header; the root mount survives the cap.
fn filesystems(section: &str) -> (Vec<SystemStatusFilesystem>, bool) {
    let mut kept: Vec<SystemStatusFilesystem> = Vec::new();
    let mut late_root = None;
    let mut count = 0_usize;
    for row in section.split('\n').skip(1).filter_map(filesystem) {
        count += 1;
        if kept.len() < MAX_LISTED {
            kept.push(row);
        } else if late_root.is_none()
            && row.mount == "/"
            && !kept.iter().any(|kept| kept.mount == "/")
        {
            late_root = Some(row);
        }
    }
    if let (Some(root), Some(slot)) = (late_root, kept.last_mut()) {
        *slot = root;
    }
    (kept, count > MAX_LISTED)
}

/// `/proc/net/dev` rows after its two header lines.
fn interfaces(section: &str) -> (Vec<SystemStatusInterface>, bool) {
    let rows = section.split('\n').skip(2).filter_map(|line| {
        let (name, rest) = line.split_once(':')?;
        let name = name.trim();
        let mut fields = rest.split_whitespace();
        let received = digits(fields.next()?)?;
        let transmitted = digits(fields.nth(7)?)?;
        (!line.starts_with(':') && name.len() <= MAX_NAME_BYTES).then(|| SystemStatusInterface {
            name: name.to_owned(),
            received_bytes: received,
            transmitted_bytes: transmitted,
        })
    });
    capped(rows, MAX_LISTED)
}

/// `pid ppid comm rss vsz stat etimes pcpu` rows; sizes are KiB.
fn process(line: &str) -> Option<SystemStatusProcess> {
    let fields: Vec<&str> = line.split_whitespace().take(8).collect();
    let [
        pid,
        parent_pid,
        name,
        resident,
        virtual_size,
        status,
        elapsed,
        rest @ ..,
    ] = &fields[..]
    else {
        return None;
    };
    Some(SystemStatusProcess {
        pid: u32::try_from(digits(pid)?).ok()?,
        parent_pid: u32::try_from(digits(parent_pid)?).ok()?,
        name: bounded(name, MAX_LABEL_BYTES),
        resident_bytes: kib(resident)?,
        virtual_bytes: kib(virtual_size)?,
        status: bounded(status, MAX_STATUS_BYTES),
        elapsed_seconds: digits(elapsed)?,
        cpu_percent_hundredths: rest.first().and_then(|cpu| hundredths(cpu)),
    })
}

/// The first 1,000 nonempty `ps` lines; truncated when more were printed.
fn processes(section: &str) -> (Vec<SystemStatusProcess>, bool) {
    let mut lines = section.split('\n').filter(|line| !line.is_empty());
    let processes = lines
        .by_ref()
        .take(MAX_PROCESSES)
        .filter_map(process)
        .collect();
    (processes, lines.next().is_some())
}

/// `<zone path> <millidegrees>` within the first 64 lines, inside (-100, 200) °C.
fn temperatures(section: &str) -> Vec<SystemStatusTemperature> {
    section
        .split('\n')
        .take(MAX_LISTED)
        .filter_map(|line| {
            let (name, value) = token(line)?;
            let magnitude = value.strip_prefix('-').unwrap_or(value);
            if name.is_empty()
                || name.len() > MAX_PATH_BYTES
                || magnitude.is_empty()
                || !magnitude.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            let millidegrees = value.parse::<i32>().ok()?;
            (-100_000 < millidegrees && millidegrees < 200_000).then(|| SystemStatusTemperature {
                name: name.to_owned(),
                millidegrees_celsius: millidegrees,
            })
        })
        .collect()
}

/// The first `limit` rows and whether more parsed rows followed.
fn capped<T>(rows: impl Iterator<Item = T>, limit: usize) -> (Vec<T>, bool) {
    let mut rows = rows.peekable();
    let kept = rows.by_ref().take(limit).collect();
    (kept, rows.peek().is_some())
}

#[cfg(test)]
#[path = "system_status.parse.tests.rs"]
mod tests;
