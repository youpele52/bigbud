use std::io;

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
use sha2::{Digest, Sha256};

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
pub(super) struct Hash(Sha256);

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
impl Hash {
    pub(super) fn new() -> io::Result<Self> {
        Ok(Self(Sha256::new()))
    }

    pub(super) fn update(&mut self, data: &[u8]) -> io::Result<()> {
        self.0.update(data);
        Ok(())
    }

    pub(super) fn finish(self) -> io::Result<[u8; 32]> {
        Ok(self.0.finalize().into())
    }
}

// sha2 0.10's default ARM backend is software-only. CommonCrypto uses Apple silicon's SHA instructions.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[repr(C)]
pub(super) struct Hash {
    count: [u32; 2],
    hash: [u32; 8],
    wbuf: [u32; 16],
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
unsafe extern "C" {
    fn CC_SHA256_Init(context: *mut Hash) -> i32;
    fn CC_SHA256_Update(context: *mut Hash, data: *const u8, len: u32) -> i32;
    fn CC_SHA256_Final(digest: *mut u8, context: *mut Hash) -> i32;
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl Hash {
    fn check(result: i32) -> io::Result<()> {
        if result == 1 {
            Ok(())
        } else {
            Err(io::Error::other("SHA-256 failed"))
        }
    }

    pub(super) fn new() -> io::Result<Self> {
        let mut context = Self {
            count: [0; 2],
            hash: [0; 8],
            wbuf: [0; 16],
        };
        // SAFETY: Hash matches CommonDigest.h's CC_SHA256_CTX and is exclusively writable.
        Self::check(unsafe { CC_SHA256_Init(&mut context) })?;
        Ok(context)
    }

    pub(super) fn update(&mut self, data: &[u8]) -> io::Result<()> {
        let len = u32::try_from(data.len()).map_err(io::Error::other)?;
        // SAFETY: the initialized context is exclusive and all len input bytes live through this call.
        Self::check(unsafe { CC_SHA256_Update(self, data.as_ptr(), len) })
    }

    pub(super) fn finish(mut self) -> io::Result<[u8; 32]> {
        let mut digest = [0; 32];
        // SAFETY: finalization consumes the initialized context and writes exactly 32 output bytes.
        Self::check(unsafe { CC_SHA256_Final(digest.as_mut_ptr(), &mut self) })?;
        Ok(digest)
    }
}

#[cfg(test)]
mod tests {
    use super::Hash;
    use sha2::{Digest, Sha256};

    #[test]
    fn incremental_hash_matches_standard_digest_across_block_boundaries() {
        let bytes = (0_u8..=255).cycle().take(262_159).collect::<Vec<_>>();
        for chunk in [63, 64, 65, 128 * 1024] {
            let mut hash = Hash::new().unwrap();
            for block in bytes.chunks(chunk) {
                hash.update(block).unwrap();
            }
            assert_eq!(hash.finish().unwrap()[..], Sha256::digest(&bytes)[..]);
        }
    }
}
