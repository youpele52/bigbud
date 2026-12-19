use super::private_directory;
use std::{env, fs, io, path::PathBuf};
#[cfg(unix)]
use std::{fs::File, io::Read, os::unix::fs::DirBuilderExt};
pub(super) struct Staging(pub(super) PathBuf, &'static [&'static str]);

fn parent(configured: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let Some(value) = configured else {
        let path = env::temp_dir();
        return path.is_absolute().then_some(path);
    };
    let path = PathBuf::from(value);
    if !path.is_absolute() || !private_directory(&path) {
        return None;
    }
    #[cfg(windows)]
    let _pins = super::platform::pin_directories(&path)?;
    Some(path)
}

pub(super) fn stage_root() -> Option<PathBuf> {
    parent(env::var_os("BIGBUD_TTS_STAGE_ROOT"))
}

impl Staging {
    pub(super) fn create(names: &'static [&'static str]) -> Option<Self> {
        let parent = stage_root()?;
        let mut nonce = [0; 16];
        #[cfg(unix)]
        File::open("/dev/urandom")
            .ok()?
            .read_exact(&mut nonce)
            .ok()?;
        #[cfg(windows)]
        {
            #[link(name = "bcrypt")]
            unsafe extern "system" {
                fn BCryptGenRandom(
                    handle: *mut std::ffi::c_void,
                    buffer: *mut u8,
                    len: u32,
                    flags: u32,
                ) -> i32;
            }
            // SAFETY: system-preferred RNG takes a null provider and a writable 16-byte buffer.
            if unsafe { BCryptGenRandom(std::ptr::null_mut(), nonce.as_mut_ptr(), 16, 2) } != 0 {
                return None;
            }
        }
        let path = parent.join(format!("bigbud-tts-{:032x}", u128::from_ne_bytes(nonce)));
        // Non-recursive create fails on collision. Never adopt an existing path.
        #[cfg(unix)]
        fs::DirBuilder::new().mode(0o700).create(&path).ok()?;
        #[cfg(windows)]
        super::platform::create_private(&path)?;
        let staging = Self(path, names);
        private_directory(&staging.0).then_some(staging)
    }

    pub(super) fn cleanup(&self) -> io::Result<()> {
        for name in self.1 {
            match fs::remove_file(self.0.join(name)) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error),
            }
        }
        fs::remove_dir(&self.0)
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        // On failed verification, failed loading or unwind, remove only our
        // known filenames. A cleanup error cannot permit loading to continue.
        if !self.0.as_os_str().is_empty() {
            let _best_effort = self.cleanup();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_override_without_falling_back() {
        let stage = Staging::create(&["file"]).unwrap();
        assert_eq!(
            parent(Some(stage.0.clone().into_os_string())).as_ref(),
            Some(&stage.0)
        );
        let file = stage.0.join("file");
        fs::write(&file, b"test").unwrap();
        for invalid in [
            PathBuf::new(),
            PathBuf::from("relative"),
            file,
            stage.0.join("absent"),
        ] {
            assert!(parent(Some(invalid.into_os_string())).is_none());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&stage.0, fs::Permissions::from_mode(0o755)).unwrap();
            assert!(parent(Some(stage.0.clone().into_os_string())).is_none());
        }
    }
}
