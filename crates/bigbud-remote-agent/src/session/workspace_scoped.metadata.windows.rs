//! Windows owner identity (phase W1): the machine is the app-scoped digest of
//! `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`, the account is the process token's
//! user SID (`sid:S-1-5-…`). Never transmit or log the raw GUID.

use std::ptr::null_mut;

use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

/// The MachineGuid text, validated as a GUID.
pub(super) fn machine_guid() -> Option<String> {
    let key = wide(r"SOFTWARE\Microsoft\Cryptography");
    let value = wide("MachineGuid");
    let mut buffer = [0u16; 64];
    let mut bytes = u32::try_from(size_of_val(&buffer)).ok()?;
    // SAFETY: both names are NUL-terminated and live; the buffer is writable for `bytes`.
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if status != 0 {
        return None;
    }
    let units = usize::try_from(bytes).ok()? / 2;
    let text = String::from_utf16(buffer.get(..units)?).ok()?;
    let text = text.trim_end_matches('\0').to_ascii_lowercase();
    let valid = text.len() == 36
        && text.char_indices().all(|(index, c)| match index {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
        && text.bytes().any(|c| c != b'0' && c != b'-');
    valid.then_some(text)
}

/// The process token's user SID in string form.
pub(super) fn account_sid() -> Option<String> {
    let mut sid = crate::workspace::scoped::current_user_sid().ok()?;
    let mut text = null_mut();
    // SAFETY: `sid` holds a valid SID copied from the token; `text` receives a LocalAlloc.
    if unsafe { ConvertSidToStringSidW(sid.as_mut_ptr().cast(), &mut text) } == 0 || text.is_null()
    {
        return None;
    }
    let mut length = 0;
    // SAFETY: `text` is NUL-terminated; scanning stops at the terminator.
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    // SAFETY: `length` units were just read from the live allocation.
    let value = String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).ok();
    // SAFETY: the string was allocated by ConvertSidToStringSidW and is freed exactly once.
    unsafe { LocalFree(text.cast()) };
    value.filter(|sid| sid.starts_with("S-1-") && sid.len() <= 184)
}
