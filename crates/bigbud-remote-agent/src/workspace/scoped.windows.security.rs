//! Owner-only security for the Windows publication receipt journal. Every journal entry is
//! created with an explicit, protected DACL that grants the current user alone, and is
//! verified on each open: the owner must be the current user and the DACL must hold exactly
//! that one grant. The configured parent folder may only be owned by and writable by the
//! current user, `SYSTEM` and `Administrators`, the Windows counterpart of the Unix `0700`
//! check.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_REVISION, AddAccessAllowedAceEx,
    DACL_SECURITY_INFORMATION, GetAce, GetLengthSid, GetSecurityDescriptorControl,
    GetTokenInformation, InitializeAcl, InitializeSecurityDescriptor, IsValidSid,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SE_DACL_PROTECTED, SECURITY_DESCRIPTOR,
    SetSecurityDescriptorControl, SetSecurityDescriptorDacl, SetSecurityDescriptorOwner,
    TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;

use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use super::super::WorkspaceError;

const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
const ACCESS_ALLOWED: u8 = 0;
const ACCESS_DENIED: u8 = 1;
const INHERIT_ONLY: u8 = 0x08;
/// Rights that remove, rename or re-permission an entry: `FILE_DELETE_CHILD`, `DELETE`,
/// `WRITE_DAC`, `WRITE_OWNER`, `GENERIC_ALL`, `GENERIC_WRITE`.
const ANCESTOR_RIGHTS: u32 =
    0x0040 | 0x0001_0000 | 0x0004_0000 | 0x0008_0000 | 0x1000_0000 | 0x4000_0000;
/// Also adding entries (`FILE_ADD_FILE`, `FILE_ADD_SUBDIRECTORY`) and `FILE_WRITE_ATTRIBUTES`
/// (which can rewrite timestamps) in the configured folder itself.
const CONTAINER_RIGHTS: u32 = ANCESTOR_RIGHTS | 0x0002 | 0x0004 | 0x0100;
/// `S-1-5-18` (LocalSystem) and `S-1-5-32-544` (BUILTIN\Administrators), binary form.
const SYSTEM: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0];
const ADMINISTRATORS: [u8; 16] = [1, 2, 0, 0, 0, 0, 0, 5, 32, 0, 0, 0, 32, 2, 0, 0];
/// `S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464` (TrustedInstaller), which
/// owns system folders such as `C:\`.
const TRUSTED_INSTALLER: [u8; 32] = [
    1, 6, 0, 0, 0, 0, 0, 5, 80, 0, 0, 0, 181, 137, 251, 56, 25, 132, 194, 203, 92, 108, 35, 109,
    87, 0, 119, 110, 192, 2, 100, 135,
];

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidData)
}

/// The process token's user SID, copied into owned storage.
pub(crate) fn current_user_sid() -> io::Result<Vec<u8>> {
    let mut token: HANDLE = null_mut();
    // SAFETY: the pseudo handle is always valid; `token` receives a new handle on success.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // u64 storage keeps the TOKEN_USER header aligned.
    let mut buffer = [0u64; 64];
    let mut needed = 0u32;
    let capacity = u32::try_from(size_of_val(&buffer)).map_err(|_| invalid())?;
    // SAFETY: the token is open with TOKEN_QUERY and the buffer is writable for `capacity`.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            capacity,
            &mut needed,
        )
    };
    let error = io::Error::last_os_error();
    // SAFETY: the token handle was opened above and is closed exactly once.
    unsafe { CloseHandle(token) };
    if ok == 0 {
        return Err(error);
    }
    // SAFETY: a successful TokenUser query wrote a TOKEN_USER at the start of the buffer.
    let sid = unsafe { buffer.as_ptr().cast::<TOKEN_USER>().read() }
        .User
        .Sid;
    // SAFETY: the SID points into `buffer`, which is live and was written by the system.
    unsafe { sid_bytes(sid) }
}

/// Copies a SID into owned storage. Valid SIDs are equal exactly when their bytes are.
///
/// # Safety
///
/// `sid` must be null or point to readable memory that the system filled with a SID (a token
/// buffer, a security descriptor or an ACE), and stay live for the call.
unsafe fn sid_bytes(sid: *mut c_void) -> io::Result<Vec<u8>> {
    // SAFETY: per the contract, a non-null `sid` is readable system-written SID memory.
    if sid.is_null() || unsafe { IsValidSid(sid) } == 0 {
        return Err(invalid());
    }
    // SAFETY: the SID is valid, so GetLengthSid reports its exact size.
    let length = unsafe { GetLengthSid(sid) } as usize;
    // SAFETY: the SID is readable for `length` bytes.
    Ok(unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), length) }.to_vec())
}

/// A self-relative-free security descriptor whose DACL grants the user, and only the user.
pub(crate) struct OwnerOnly {
    descriptor: Box<SECURITY_DESCRIPTOR>,
    _acl: Vec<u64>,
    _sid: Vec<u8>,
}

impl OwnerOnly {
    pub(crate) fn new(user: &[u8]) -> io::Result<Self> {
        let mut sid = user.to_vec();
        let sid_ptr: *mut c_void = sid.as_mut_ptr().cast();
        let acl_bytes = size_of::<ACL>() + size_of::<ACCESS_ALLOWED_ACE>() + sid.len();
        let mut acl = vec![0u64; acl_bytes.div_ceil(8)];
        let acl_ptr = acl.as_mut_ptr().cast::<ACL>();
        let acl_size = u32::try_from(acl.len() * 8).map_err(|_| invalid())?;
        let mut descriptor = Box::new(SECURITY_DESCRIPTOR::default());
        let descriptor_ptr: PSECURITY_DESCRIPTOR = (&raw mut *descriptor).cast();
        // SAFETY: every buffer is owned by the returned value and sized for its structure; the
        // descriptor stores pointers to the ACL and SID, which move only with their heap data.
        let ok = unsafe {
            InitializeAcl(acl_ptr, acl_size, ACL_REVISION) != 0
                && AddAccessAllowedAceEx(acl_ptr, ACL_REVISION, 0, FILE_ALL_ACCESS, sid_ptr) != 0
                && InitializeSecurityDescriptor(descriptor_ptr, SECURITY_DESCRIPTOR_REVISION) != 0
                && SetSecurityDescriptorOwner(descriptor_ptr, sid_ptr, 0) != 0
                && SetSecurityDescriptorDacl(descriptor_ptr, 1, acl_ptr, 0) != 0
                && SetSecurityDescriptorControl(
                    descriptor_ptr,
                    SE_DACL_PROTECTED,
                    SE_DACL_PROTECTED,
                ) != 0
        };
        if !ok {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            descriptor,
            _acl: acl,
            _sid: sid,
        })
    }

    pub(crate) fn as_ptr(&self) -> *const c_void {
        (&raw const *self.descriptor).cast()
    }
}

/// `(type, flags, mask, sid)` of one ACE.
type Ace = (u8, u8, u32, Vec<u8>);

/// Owner and DACL of an open handle (which needs `READ_CONTROL`), freed on drop.
struct Security {
    descriptor: PSECURITY_DESCRIPTOR,
    owner: *mut c_void,
    dacl: *mut ACL,
}

impl Drop for Security {
    fn drop(&mut self) {
        // SAFETY: the descriptor was allocated by GetSecurityInfo and is freed exactly once.
        unsafe { LocalFree(self.descriptor) };
    }
}

impl Security {
    fn of(handle: &OwnedHandle) -> io::Result<Self> {
        let mut value = Self {
            descriptor: null_mut(),
            owner: null_mut(),
            dacl: null_mut(),
        };
        // SAFETY: the handle is open; every out pointer is a live local.
        let code = unsafe {
            GetSecurityInfo(
                handle.as_raw_handle(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut value.owner,
                null_mut(),
                &mut value.dacl,
                null_mut(),
                &mut value.descriptor,
            )
        };
        if code != 0 {
            // Win32 error codes fit in i32; an impossible larger value still reports an error.
            return Err(io::Error::from_raw_os_error(
                i32::try_from(code).unwrap_or(i32::MAX),
            ));
        }
        if value.dacl.is_null() {
            return Err(invalid());
        }
        Ok(value)
    }

    fn protected(&self) -> io::Result<bool> {
        let mut control = 0u16;
        let mut revision = 0u32;
        // SAFETY: the descriptor came from GetSecurityInfo and is live.
        if unsafe { GetSecurityDescriptorControl(self.descriptor, &mut control, &mut revision) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(control & SE_DACL_PROTECTED != 0)
    }

    fn owner(&self) -> io::Result<Vec<u8>> {
        // SAFETY: the owner pointer is null or points into the live descriptor.
        unsafe { sid_bytes(self.owner) }
    }

    fn aces(&self) -> io::Result<Vec<Ace>> {
        // SAFETY: the DACL pointer is non-null and points into the live descriptor.
        let count = unsafe { (*self.dacl).AceCount };
        let mut aces = Vec::with_capacity(usize::from(count));
        for index in 0..u32::from(count) {
            let mut ace: *mut c_void = null_mut();
            // SAFETY: `index` is below the DACL's ACE count.
            if unsafe { GetAce(self.dacl, index, &mut ace) } == 0 || ace.is_null() {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: every ACE starts with an ACE_HEADER.
            let header = unsafe { ace.cast::<ACE_HEADER>().read_unaligned() };
            if header.AceType != ACCESS_ALLOWED && header.AceType != ACCESS_DENIED {
                return Err(invalid());
            }
            // SAFETY: allowed and denied ACEs share the ACCESS_ALLOWED_ACE layout.
            let mask = unsafe { ace.cast::<ACCESS_ALLOWED_ACE>().read_unaligned() }.Mask;
            let sid_offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
            // SAFETY: the SID starts at `SidStart` inside the ACE.
            let sid = unsafe { ace.cast::<u8>().add(sid_offset) }.cast::<c_void>();
            // SAFETY: the SID lies inside this ACE in the live descriptor.
            aces.push((header.AceType, header.AceFlags, mask, unsafe {
                sid_bytes(sid)
            }?));
        }
        Ok(aces)
    }
}

/// Owner is the user and the protected DACL holds exactly one grant, to the user.
pub(crate) fn require_owner_only(handle: &OwnedHandle, user: &[u8]) -> Result<(), WorkspaceError> {
    let security = Security::of(handle).map_err(WorkspaceError::Io)?;
    let aces = security.aces().map_err(|_| WorkspaceError::OutsideRoot)?;
    let only_user = matches!(aces.as_slice(), [(ACCESS_ALLOWED, _, _, sid)] if sid == user);
    if security.owner().map_err(|_| WorkspaceError::OutsideRoot)? != user
        || !only_user
        || !security.protected().map_err(WorkspaceError::Io)?
    {
        return Err(WorkspaceError::OutsideRoot);
    }
    Ok(())
}

/// No principal other than the user, `SYSTEM` or `Administrators` may own or change the
/// configured folder, and none other than those (or `TrustedInstaller`) may own, rename or
/// re-permission a folder above it, the counterpart of the Unix ancestor walk.
pub(crate) fn require_private_container(
    handle: &OwnedHandle,
    user: &[u8],
) -> Result<(), WorkspaceError> {
    require_trusted(handle, user, CONTAINER_RIGHTS)
}

/// Adding new entries is allowed above the folder (for example `C:\`); replacing, renaming
/// or re-permissioning one is not.
pub(crate) fn require_trusted_ancestor(
    handle: &OwnedHandle,
    user: &[u8],
) -> Result<(), WorkspaceError> {
    require_trusted(handle, user, ANCESTOR_RIGHTS)
}

fn require_trusted(handle: &OwnedHandle, user: &[u8], rights: u32) -> Result<(), WorkspaceError> {
    let security = Security::of(handle).map_err(WorkspaceError::Io)?;
    let trusted = |sid: &[u8]| {
        sid == user || sid == SYSTEM || sid == ADMINISTRATORS || sid == TRUSTED_INSTALLER
    };
    // An elevated user's new folders are owned by Administrators; any owner can rewrite the
    // DACL, so it must be trusted too.
    if !trusted(&security.owner().map_err(|_| WorkspaceError::OutsideRoot)?) {
        return Err(WorkspaceError::OutsideRoot);
    }
    for (kind, flags, mask, sid) in security.aces().map_err(|_| WorkspaceError::OutsideRoot)? {
        if kind == ACCESS_ALLOWED
            && flags & INHERIT_ONLY == 0
            && mask & rights != 0
            && !trusted(&sid)
        {
            return Err(WorkspaceError::OutsideRoot);
        }
    }
    Ok(())
}
