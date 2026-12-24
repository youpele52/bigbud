use super::MemorySample;
use std::mem::size_of;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

#[derive(Debug, Clone, Default)]
pub(super) struct WindowsMemorySource;

impl WindowsMemorySource {
    pub(super) fn sample(&self) -> MemorySample {
        let mut status = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: the pseudo-handle is valid for this process and must not be closed.
        let mut sample = MemorySample {
            host_rss_bytes: working_set(unsafe { GetCurrentProcess() }),
            ..Default::default()
        };
        // SAFETY: status is writable and advertises its exact size.
        if unsafe { GlobalMemoryStatusEx(&mut status) } != 0
            && status.ullTotalPhys > 0
            && status.ullAvailPhys <= status.ullTotalPhys
        {
            sample.available_bytes = Some(status.ullAvailPhys);
            sample.total_bytes = Some(status.ullTotalPhys);
        }
        sample
    }
}

pub(in crate::terminal_policy) fn working_set(process: HANDLE) -> Option<u64> {
    let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let mut counters = PROCESS_MEMORY_COUNTERS {
        cb: size,
        ..Default::default()
    };
    // SAFETY: callers retain the process handle throughout the call; counters has size bytes.
    (unsafe { K32GetProcessMemoryInfo(process, &mut counters, size) } != 0)
        .then_some(counters.WorkingSetSize as u64)
}
