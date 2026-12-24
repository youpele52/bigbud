//! Creating the program: suspended, in the AppContainer, inheriting only the
//! listed handles, with an explicit environment and working directory.

use std::ffi::c_void;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::ptr;

use windows_sys::Win32::Foundation::{
    DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::SECURITY_CAPABILITIES;
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, InitializeProcThreadAttributeList,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_INFORMATION, STARTF_USESTDHANDLES,
    STARTUPINFOEXW, UpdateProcThreadAttribute,
};

use super::appcontainer::ContainerSid;
use super::sys::{check, last_error, setup};
use crate::error::SandboxError;

pub struct Child {
    pub process: OwnedHandle,
    pub thread: OwnedHandle,
}

/// An inheritable duplicate of `handle`, closed by the caller after launch.
pub fn inheritable(
    handle: BorrowedHandle<'_>,
    stage: &'static str,
) -> Result<OwnedHandle, SandboxError> {
    let mut copy: HANDLE = ptr::null_mut();
    // SAFETY: duplicates a handle that is open for the borrow's lifetime within
    // this process; `copy` is a valid out-parameter.
    check(
        unsafe {
            let this = GetCurrentProcess();
            DuplicateHandle(
                this,
                handle.as_raw_handle(),
                this,
                &raw mut copy,
                0,
                1,
                DUPLICATE_SAME_ACCESS,
            )
        },
        stage,
    )?;
    // SAFETY: DuplicateHandle succeeded, so `copy` is new and owned only here.
    unsafe { super::sys::owned(copy, stage) }
}

/// An inheritable copy of this process's standard handle, or `None` if it has
/// none (a detached launcher). The child then gets a null handle there.
pub fn std_handle(which: STD_HANDLE) -> Result<Option<OwnedHandle>, SandboxError> {
    // SAFETY: GetStdHandle takes a constant and returns a borrowed handle.
    let handle = unsafe { GetStdHandle(which) };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Ok(None);
    }
    // SAFETY: a valid standard handle of this process stays open while it is
    // duplicated; the launcher never closes or replaces its standard handles.
    let borrowed = unsafe { BorrowedHandle::borrow_raw(handle) };
    inheritable(borrowed, "std-handle").map(Some)
}

pub const STDIN: STD_HANDLE = STD_INPUT_HANDLE;
pub const STDOUT: STD_HANDLE = STD_OUTPUT_HANDLE;
pub const STDERR: STD_HANDLE = STD_ERROR_HANDLE;

/// A process/thread attribute list backed by an 8-byte aligned buffer.
struct Attributes {
    buffer: Vec<u64>,
}

impl Attributes {
    fn new(count: u32) -> Result<Self, SandboxError> {
        let mut size = 0usize;
        // SAFETY: the documented size query: null list, valid size pointer. It
        // fails with ERROR_INSUFFICIENT_BUFFER and sets `size`.
        let _query =
            unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), count, 0, &raw mut size) };
        if size == 0 {
            return Err(setup("attribute-list", last_error()));
        }
        let mut attributes = Self {
            buffer: vec![0u64; size.div_ceil(8)],
        };
        // SAFETY: the buffer is at least `size` bytes and stays allocated (and
        // unmoved: the Vec is never resized) until Drop deletes the list.
        check(
            unsafe {
                InitializeProcThreadAttributeList(attributes.list(), count, 0, &raw mut size)
            },
            "attribute-list",
        )?;
        Ok(attributes)
    }

    fn list(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buffer.as_mut_ptr().cast()
    }

    /// # Safety
    /// `value` must point to `size` bytes that stay valid until the process is
    /// created, in the layout the attribute documents.
    unsafe fn update(
        &mut self,
        attribute: u32,
        value: *const c_void,
        size: usize,
    ) -> Result<(), SandboxError> {
        let list = self.list();
        // SAFETY: an initialised list; the caller guarantees `value` and `size`.
        check(
            unsafe {
                UpdateProcThreadAttribute(
                    list,
                    0,
                    attribute as usize,
                    value,
                    size,
                    ptr::null_mut(),
                    ptr::null(),
                )
            },
            "attribute-update",
        )
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: the list was initialised in `new` and is deleted exactly once.
        unsafe { DeleteProcThreadAttributeList(self.list()) };
    }
}

pub struct Launch<'a> {
    pub application: &'a [u16],
    pub command_line: Vec<u16>,
    pub environment: &'a [u16],
    pub directory: &'a [u16],
    pub sid: &'a ContainerSid,
    /// Standard input, output and error; each must be inheritable or `None`.
    pub std: [Option<&'a OwnedHandle>; 3],
    /// Every other inheritable handle the child receives.
    pub extra: &'a [&'a OwnedHandle],
}

/// Creates the process suspended. The caller assigns it to the job, then resumes.
pub fn spawn_suspended(mut launch: Launch) -> Result<Child, SandboxError> {
    let raw = |handle: Option<&OwnedHandle>| handle.map_or(ptr::null_mut(), |h| h.as_raw_handle());
    let mut inherit: Vec<HANDLE> = launch
        .std
        .iter()
        .flatten()
        .map(|h| h.as_raw_handle())
        .collect();
    inherit.extend(launch.extra.iter().map(|h| h.as_raw_handle()));
    let mut capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: launch.sid.as_psid(),
        Capabilities: ptr::null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    };
    let mut attributes = Attributes::new(if inherit.is_empty() { 1 } else { 2 })?;
    // SAFETY: `capabilities` (no capabilities, the container SID) and `inherit`
    // live until after CreateProcessW below.
    unsafe {
        attributes.update(
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            (&raw mut capabilities).cast_const().cast(),
            size_of::<SECURITY_CAPABILITIES>(),
        )?;
        if !inherit.is_empty() {
            attributes.update(
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                inherit.as_ptr().cast(),
                size_of::<HANDLE>() * inherit.len(),
            )?;
        }
    }
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    let [input, output, error] = launch.std;
    startup.StartupInfo.hStdInput = raw(input);
    startup.StartupInfo.hStdOutput = raw(output);
    startup.StartupInfo.hStdError = raw(error);
    startup.lpAttributeList = attributes.list();
    let mut info = PROCESS_INFORMATION::default();
    // SAFETY: every string is NUL-terminated and outlives the call; the command
    // line buffer is mutable as CreateProcessW requires; the environment block
    // is UTF-16 and double-NUL-terminated; the attribute list and everything it
    // points to are alive; `info` is a valid out-parameter.
    check(
        unsafe {
            CreateProcessW(
                launch.application.as_ptr(),
                launch.command_line.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                i32::from(!inherit.is_empty()),
                CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                launch.environment.as_ptr().cast(),
                launch.directory.as_ptr(),
                &raw const startup.StartupInfo,
                &raw mut info,
            )
        },
        "create-process",
    )?;
    // SAFETY: CreateProcessW succeeded, so both handles are new and owned here.
    Ok(unsafe {
        Child {
            process: OwnedHandle::from_raw_handle(info.hProcess),
            thread: OwnedHandle::from_raw_handle(info.hThread),
        }
    })
}
