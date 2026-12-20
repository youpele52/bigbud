//! The job object: process-tree lifetime, limits and UI restrictions, plus the
//! console handler that turns a cancel into killing the whole tree. A cancel
//! that arrives before the job exists is remembered and applied when it does.

use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_PROCESS_MEMORY, JOB_OBJECT_UILIMIT_DESKTOP,
    JOB_OBJECT_UILIMIT_DISPLAYSETTINGS, JOB_OBJECT_UILIMIT_EXITWINDOWS,
    JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
    JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
    JOBOBJECT_BASIC_UI_RESTRICTIONS, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectBasicUIRestrictions, JobObjectExtendedLimitInformation, SetInformationJobObject,
    TerminateJobObject,
};
use windows_sys::core::BOOL;

use super::sys::{check, owned, setup};
use crate::error::SandboxError;
use crate::spec::Limits;

/// `STATUS_CONTROL_C_EXIT`: the exit code of every process killed by a cancel.
pub const CANCELLED_EXIT: u32 = 0xC000_013A;

/// Breakaway flags are deliberately absent: nothing may leave the job.
const LIMITS: u32 = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
    | JOB_OBJECT_LIMIT_PROCESS_MEMORY
    | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
const UI_LIMITS: u32 = JOB_OBJECT_UILIMIT_DESKTOP
    | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
    | JOB_OBJECT_UILIMIT_EXITWINDOWS
    | JOB_OBJECT_UILIMIT_GLOBALATOMS
    | JOB_OBJECT_UILIMIT_HANDLES
    | JOB_OBJECT_UILIMIT_READCLIPBOARD
    | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
    | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS;

static JOB: Mutex<Option<OwnedHandle>> = Mutex::new(None);
static CANCELLED: AtomicBool = AtomicBool::new(false);

fn slot() -> MutexGuard<'static, Option<OwnedHandle>> {
    // A poisoned lock still holds a valid handle; killing the tree matters more.
    JOB.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

unsafe extern "system" fn on_console(_event: u32) -> BOOL {
    CANCELLED.store(true, Ordering::SeqCst);
    close();
    1
}

/// Installs the console handler. Call before the job or the child exists.
pub fn install_cancel() -> Result<(), SandboxError> {
    // SAFETY: `on_console` is a valid handler for the life of the process and
    // only takes a lock and closes a handle.
    check(
        unsafe { SetConsoleCtrlHandler(Some(on_console), 1) },
        "console-handler",
    )
}

pub fn cancelled() -> bool {
    CANCELLED.load(Ordering::SeqCst)
}

fn set<T>(job: HANDLE, class: i32, value: &T, stage: &'static str) -> Result<(), SandboxError> {
    let size = u32::try_from(size_of::<T>()).map_err(|_| setup(stage, 0))?;
    // SAFETY: `value` is the structure the information class expects, of
    // exactly `size` bytes, and outlives the call.
    check(
        unsafe { SetInformationJobObject(job, class, (&raw const *value).cast(), size) },
        stage,
    )
}

/// Creates the configured job and makes it the one this process cancels.
pub fn create(limits: &Limits) -> Result<(), SandboxError> {
    // SAFETY: default security, unnamed (so no other process can open it by
    // name); the returned handle is new and owned only here.
    let job = unsafe { owned(CreateJobObjectW(std::ptr::null(), std::ptr::null()), "job") }?;
    let memory = usize::try_from(limits.max_memory_bytes).map_err(|_| setup("job-limits", 0))?;
    // SAFETY: an all-zero JOBOBJECT_EXTENDED_LIMIT_INFORMATION is the documented
    // "no limits" value; the fields used are set below.
    let mut extended: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    extended.BasicLimitInformation.LimitFlags = LIMITS;
    extended.BasicLimitInformation.ActiveProcessLimit = 1;
    extended.ProcessMemoryLimit = memory;
    set(
        job.as_raw_handle(),
        JobObjectExtendedLimitInformation,
        &extended,
        "job-limits",
    )?;
    let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS {
        UIRestrictionsClass: UI_LIMITS,
    };
    set(
        job.as_raw_handle(),
        JobObjectBasicUIRestrictions,
        &ui,
        "job-ui-limits",
    )?;
    *slot() = Some(job);
    Ok(())
}

/// Puts the still-suspended process in the job; refuses if a cancel came first.
pub fn assign(process: &OwnedHandle) -> Result<(), SandboxError> {
    let guard = slot();
    let job = guard.as_ref().ok_or(setup("job-assign", 0))?;
    // SAFETY: both handles are open; the job handle stays open while the lock
    // is held.
    check(
        unsafe { AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) },
        "job-assign",
    )?;
    drop(guard);
    if cancelled() {
        close();
        return Err(setup("cancelled", CANCELLED_EXIT));
    }
    Ok(())
}

/// Kills every process in the job and closes it. Idempotent.
pub fn close() {
    if let Some(job) = slot().take() {
        // SAFETY: an open job handle. Closing it alone would also kill the tree
        // (kill on close); terminating first makes the exit code deterministic.
        let _terminated = unsafe { TerminateJobObject(job.as_raw_handle(), CANCELLED_EXIT) };
        drop(job);
    }
}
