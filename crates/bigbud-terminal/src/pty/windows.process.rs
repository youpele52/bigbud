use super::{check, console::Console, environment};
use std::{
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    ptr,
};
use windows_sys::Win32::System::{JobObjects::*, Threading::*};

pub(super) fn job() -> io::Result<OwnedHandle> {
    // SAFETY: null name and security create a private non-inheritable job.
    let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: sole owner of the newly created job handle.
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: live job and matching structure, information class and byte length.
    check(unsafe {
        SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            ptr::from_ref(&limits).cast(),
            size_of_val(&limits) as u32,
        )
    })?;
    Ok(job)
}

pub(super) fn active(job: &OwnedHandle) -> io::Result<u32> {
    let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
    // SAFETY: private live job, exclusive writable accounting buffer of the indicated size.
    check(unsafe {
        QueryInformationJobObject(
            job.as_raw_handle(),
            JobObjectBasicAccountingInformation,
            ptr::from_mut(&mut info).cast(),
            size_of_val(&info) as u32,
            ptr::null_mut(),
        )
    })?;
    Ok(info.ActiveProcesses)
}

struct Attributes(Vec<usize>);
impl Attributes {
    fn new() -> io::Result<Self> {
        let mut size = 0;
        // SAFETY: documented sizing call; null buffer is expected to fail and set size.
        let _sizing =
            unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 2, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        // SAFETY: pointer-aligned storage covers the queried size and never reallocates.
        check(unsafe {
            InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 2, 0, &mut size)
        })?;
        Ok(Self(storage))
    }
    fn raw(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: successfully initialized list remains live until this unique drop.
        unsafe { DeleteProcThreadAttributeList(self.raw()) };
    }
}

pub(super) fn launch(
    console: &Console,
    job: &OwnedHandle,
    cwd: &Path,
    shell: &str,
    args: &[String],
    env: &[u16],
) -> io::Result<(OwnedHandle, u32)> {
    let program = environment::wide(environment::executable(shell)?.as_os_str())?;
    let cwd = environment::wide(cwd.as_os_str())?;
    let mut line = environment::command(shell, args)?;
    let jobs = [job.as_raw_handle()];
    let mut attrs = Attributes::new()?;
    // SAFETY: PSEUDOCONSOLE takes the HPCON itself, JOB_LIST takes a handle array.
    // Both stay live through CreateProcessW and attribute list deletion.
    unsafe {
        check(UpdateProcThreadAttribute(
            attrs.raw(),
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            console.raw() as *const _,
            size_of::<isize>(),
            ptr::null_mut(),
            ptr::null_mut(),
        ))?;
        check(UpdateProcThreadAttribute(
            attrs.raw(),
            0,
            PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
            jobs.as_ptr().cast(),
            size_of_val(&jobs),
            ptr::null_mut(),
            ptr::null_mut(),
        ))?;
    }
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.lpAttributeList = attrs.raw();
    let mut child = PROCESS_INFORMATION::default();
    // SAFETY: terminated UTF-16 buffers, mutable command line, double-NUL environment,
    // valid extended startup attributes and exclusive output. Job assignment is atomic
    // with creation, so no child code can run outside containment. No handles inherited.
    check(unsafe {
        CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(),
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut child,
        )
    })?;
    // SAFETY: success transferred both distinct handles; only the process is retained.
    unsafe {
        drop(OwnedHandle::from_raw_handle(child.hThread));
        Ok((
            OwnedHandle::from_raw_handle(child.hProcess),
            child.dwProcessId,
        ))
    }
}
