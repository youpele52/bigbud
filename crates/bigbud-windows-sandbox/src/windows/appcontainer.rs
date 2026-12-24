//! The AppContainer identity: the profile, its SID, the two ACL grants, and the
//! refusal to run elevated.

use std::ptr;

use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, HANDLE, S_OK};
use windows_sys::Win32::Security::Authorization::{
    EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW, NO_MULTIPLE_TRUSTEE, SE_FILE_OBJECT,
    SetEntriesInAclW, SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, FreeSid, GetTokenInformation, PSECURITY_DESCRIPTOR, PSID,
    SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ALL_ACCESS, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use super::sys::{LocalBlock, check, check_code, owned};
use crate::error::SandboxError;
use crate::plan::wide;

/// `HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)`.
const PROFILE_EXISTS: i32 = (0x8007_0000_u32 | ERROR_ALREADY_EXISTS) as i32;
const DESCRIPTION: &str = "bigbud provider sandbox (no capabilities)";

pub const PAYLOAD_ACCESS: u32 = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
pub const STATE_ACCESS: u32 = FILE_ALL_ACCESS;

/// An AppContainer SID, freed with `FreeSid` as both creating calls document.
pub struct ContainerSid(PSID);

impl ContainerSid {
    pub fn as_psid(&self) -> PSID {
        self.0
    }
}

impl Drop for ContainerSid {
    fn drop(&mut self) {
        // SAFETY: the SID came from CreateAppContainerProfile or
        // DeriveAppContainerSidFromAppContainerName and is freed exactly once.
        let _released = unsafe { FreeSid(self.0) };
    }
}

/// Creates the profile with no capabilities, or derives the SID of an existing
/// profile with that name. Existing profiles are used, never deleted: the
/// process token's capabilities come only from the launch attributes, which
/// always list none.
pub fn ensure_profile(name: &str) -> Result<ContainerSid, SandboxError> {
    let wide_name = wide(name);
    let description = wide(DESCRIPTION);
    let mut sid: PSID = ptr::null_mut();
    // SAFETY: all strings are NUL-terminated and outlive the call; a null
    // capability array with count 0 requests no capabilities; `sid` is a valid
    // out-parameter.
    let created = unsafe {
        CreateAppContainerProfile(
            wide_name.as_ptr(),
            wide_name.as_ptr(),
            description.as_ptr(),
            ptr::null(),
            0,
            &raw mut sid,
        )
    };
    if created == S_OK && !sid.is_null() {
        return Ok(ContainerSid(sid));
    }
    if created != PROFILE_EXISTS {
        return Err(SandboxError::AppContainerUnavailable(created as u32));
    }
    // SAFETY: NUL-terminated name and a valid out-parameter.
    let derived =
        unsafe { DeriveAppContainerSidFromAppContainerName(wide_name.as_ptr(), &raw mut sid) };
    if derived != S_OK || sid.is_null() {
        return Err(SandboxError::AppContainerUnavailable(derived as u32));
    }
    Ok(ContainerSid(sid))
}

/// Adds one inheritable allow ACE for `sid` to the DACL of `path`, keeping the
/// existing entries. `SetNamedSecurityInfoW` propagates it to existing children.
pub fn grant(
    path: &str,
    sid: &ContainerSid,
    access: u32,
    stage: &'static str,
) -> Result<(), SandboxError> {
    let wide_path = wide(path);
    let mut dacl: *mut ACL = ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = ptr::null_mut();
    // SAFETY: NUL-terminated path; only the DACL is requested, the other
    // out-parameters are null as documented; `descriptor` owns `dacl`.
    let code = unsafe {
        GetNamedSecurityInfoW(
            wide_path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            &raw mut dacl,
            ptr::null_mut(),
            &raw mut descriptor,
        )
    };
    let _descriptor = LocalBlock(descriptor);
    check_code(code, stage)?;
    let entry = EXPLICIT_ACCESS_W {
        grfAccessPermissions: access,
        grfAccessMode: GRANT_ACCESS,
        grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: ptr::null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_UNKNOWN,
            // With TRUSTEE_IS_SID this field carries the SID pointer.
            ptstrName: sid.as_psid().cast(),
        },
    };
    let mut merged: *mut ACL = ptr::null_mut();
    // SAFETY: one valid entry whose SID outlives the call; `dacl` is the
    // object's current DACL (or null); `merged` is a valid out-parameter.
    let code = unsafe { SetEntriesInAclW(1, &raw const entry, dacl, &raw mut merged) };
    let _merged = LocalBlock(merged.cast());
    check_code(code, stage)?;
    // SAFETY: NUL-terminated path and the ACL built above; owner, group and SACL
    // are not changed.
    let code = unsafe {
        SetNamedSecurityInfoW(
            wide_path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            merged,
            ptr::null(),
        )
    };
    check_code(code, stage)
}

/// An elevated launcher would hand an administrator's ambient authority to
/// everything it touches (and could have a loopback exemption), so it refuses.
pub fn refuse_elevated() -> Result<(), SandboxError> {
    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: the pseudo-handle of this process and a valid out-parameter.
    check(
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) },
        "token",
    )?;
    // SAFETY: OpenProcessToken succeeded, so `token` is new and owned only here.
    let token = unsafe { owned(token, "token") }?;
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut written = 0u32;
    // SAFETY: the buffer is a TOKEN_ELEVATION of exactly the size passed.
    check(
        unsafe {
            GetTokenInformation(
                std::os::windows::io::AsRawHandle::as_raw_handle(&token),
                TokenElevation,
                (&raw mut elevation).cast(),
                size_of::<TOKEN_ELEVATION>() as u32,
                &raw mut written,
            )
        },
        "token-elevation",
    )?;
    if elevation.TokenIsElevated != 0 {
        return Err(SandboxError::Elevated);
    }
    Ok(())
}
