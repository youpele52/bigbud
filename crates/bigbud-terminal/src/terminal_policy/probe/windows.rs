//! ConPTY has no foreground group. A dedicated non-breakaway job covers shell descendants
//! without changing the host's process-wide console attachment. Background work also protects.
use super::ProcessProbe;
use super::windows_policy::{shell_only, tree_bytes};
use crate::terminal_policy::memory::windows::working_set;
use std::collections::HashMap;
use std::ffi::OsString;
use std::io;
use std::mem::size_of;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use windows_sys::Win32::Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::JobObjects::{
    JobObjectBasicProcessIdList, QueryInformationJobObject,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};

// The descriptor-based API must still fail closed if used without containment.
pub(super) use super::unsupported::{foreground_group, process_group};

// JOBOBJECT_BASIC_PROCESS_ID_LIST with bounded storage for its variable length tail.
#[repr(C)]
struct Members {
    assigned: u32,
    listed: u32,
    ids: [usize; 64],
}

impl<S> ProcessProbe<S> {
    /// Call only with the dedicated job containing the shell since before it first ran.
    pub fn windows_foreground_program(&self, child_pid: u32, job: BorrowedHandle<'_>) -> bool {
        let mut members = Members {
            assigned: 0,
            listed: 0,
            ids: [0; 64],
        };
        // SAFETY: job stays borrowed; members matches the ABI and the advertised byte capacity.
        let success = unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicProcessIdList,
                (&raw mut members).cast(),
                size_of::<Members>() as u32,
                std::ptr::null_mut(),
            )
        };
        if success == 0 {
            return true;
        }
        let Some(ids) = members.ids.get(..members.listed as usize) else {
            return true;
        };
        !shell_only(child_pid, members.assigned, ids, |pid| {
            image(pid).ok()?.file_name()?.to_str().map(str::to_owned)
        })
    }
}

fn open(pid: u32) -> io::Result<OwnedHandle> {
    // SAFETY: OpenProcess checks the PID and returns a fresh, non-inheritable handle or NULL.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: sole owner of the successful OpenProcess result.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn image(pid: u32) -> io::Result<PathBuf> {
    let process = open(pid)?;
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    // SAFETY: process is live and len specifies buffer capacity in UTF-16 units.
    if unsafe {
        QueryFullProcessImageNameW(process.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut len)
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let image = buffer
        .get(..len as usize)
        .ok_or(io::ErrorKind::InvalidData)?;
    Ok(OsString::from_wide(image).into())
}

pub(super) fn executable(pid: i32) -> io::Result<PathBuf> {
    image(u32::try_from(pid).map_err(|_| io::ErrorKind::InvalidInput)?)
}

fn snapshot() -> Option<HashMap<u32, Vec<u32>>> {
    // SAFETY: requesting process metadata only; the PID argument is ignored.
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if raw == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: the snapshot is a fresh CloseHandle-compatible handle.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: snapshot remains owned and entry is initialized with its ABI size.
    if unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) } == 0 {
        return None;
    }
    let mut children = HashMap::<u32, Vec<u32>>::new();
    loop {
        children.entry(entry.th32ProcessID).or_default();
        children
            .entry(entry.th32ParentProcessID)
            .or_default()
            .push(entry.th32ProcessID);
        // SAFETY: same live snapshot and writable entry as Process32FirstW.
        if unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) } == 0 {
            return (io::Error::last_os_error().raw_os_error() == Some(ERROR_NO_MORE_FILES as i32))
                .then_some(children);
        }
    }
}

pub(super) fn tree_rss(roots: &[i32]) -> Vec<Option<u64>> {
    if roots.is_empty() {
        return Vec::new();
    }
    let Some(children) = snapshot() else {
        return vec![None; roots.len()];
    };
    roots
        .iter()
        .map(|&pid| {
            let root = u32::try_from(pid).ok()?;
            children.get(&root)?;
            tree_bytes(root, &children, |pid| {
                let process = open(pid).ok()?;
                working_set(process.as_raw_handle())
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::AsHandle;

    #[test]
    fn live_process_and_invalid_job() {
        let pid = std::process::id();
        let process = open(pid).unwrap();
        assert!(image(pid).unwrap().is_absolute());
        assert!(ProcessProbe::new().windows_foreground_program(pid, process.as_handle()));
        let totals = tree_rss(&[-1, pid as i32]);
        assert_eq!(totals[0], None);
        assert!(totals[1].is_some_and(|bytes| bytes > 0));
    }
}
