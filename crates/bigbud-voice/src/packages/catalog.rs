use serde_json::{Value, json};

use super::lifecycle;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Profile {
    Online,
    Windowed,
}

impl Profile {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Windowed => "windowed",
        }
    }

    pub const fn contract(self) -> &'static str {
        match self {
            Self::Online => "sherpa-onnx-2.0.4/online-rnnt-16k-80-greedy-pad2560-24000-tags-v1",
            Self::Windowed => "sherpa-onnx-2.0.4/nemo-rnnt-16k-80-greedy-phrase12-preview4-tags-v1",
        }
    }

    pub const fn min_free_ram(self) -> u64 {
        match self {
            Self::Online => 768 << 20,
            Self::Windowed => 2560 << 20,
        }
    }

    const fn preview_mode(self) -> &'static str {
        match self {
            Self::Online => "streaming",
            Self::Windowed => "windowed",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FileRole {
    Encoder,
    Decoder,
    Joiner,
    Tokens,
}

impl FileRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Encoder => "encoder",
            Self::Decoder => "decoder",
            Self::Joiner => "joiner",
            Self::Tokens => "tokens",
        }
    }

    pub const fn filename(self) -> &'static str {
        match self {
            Self::Encoder => "encoder.onnx",
            Self::Decoder => "decoder.onnx",
            Self::Joiner => "joiner.onnx",
            Self::Tokens => "tokens.txt",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct FilePin {
    pub role: FileRole,
    pub directory: &'static str,
    pub name: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

impl FilePin {
    pub const fn filename(self) -> &'static str {
        self.role.filename()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Package {
    pub id: &'static str,
    pub profile: Profile,
    pub revision: &'static str,
    pub repository: &'static str,
    pub directory: &'static str,
    pub name: &'static str,
    pub license: &'static str,
    pub languages: &'static [&'static str],
    pub regional_languages: &'static [&'static str],
    pub files: &'static [FilePin],
}

const MINI_FILES: &[FilePin] = &[
    FilePin {
        role: FileRole::Encoder,
        directory: "tok234-mini-int8",
        name: "encoder.onnx",
        bytes: 131_507_590,
        sha256: "f6027f5722be081a9edd3b85cdec89e6c5fa45c5346fc358fc8d40f8ba55c64b",
    },
    FilePin {
        role: FileRole::Decoder,
        directory: "tok234-mini-int8",
        name: "decoder.onnx",
        bytes: 5_921_945,
        sha256: "2a11ae5bae98f4835c1df2a38e6379fd7a458b0fe028323cf1a9d6b66af4435c",
    },
    FilePin {
        role: FileRole::Joiner,
        directory: "tok234-mini-int8",
        name: "joiner.onnx",
        bytes: 3_386_555,
        sha256: "fca120d16f282b18d1b5fb626542b756da66927a10b2c467ea6e2a265d1c56cf",
    },
    FilePin {
        role: FileRole::Tokens,
        directory: "tok234-mini-int8",
        name: "tokens.txt",
        bytes: 48_569,
        sha256: "b487aafc9bd50b77593d1f7e1bc42d145cbe2ebca71280b8f54255870bab6db4",
    },
];

const LARGE_FILES: &[FilePin] = &[
    FilePin {
        role: FileRole::Encoder,
        directory: "tok234-int8",
        name: "encoder.onnx",
        bytes: 881_597_451,
        sha256: "4f8d1871519acf68c629140aa3d9ba6748dd372bed25cef60c98331c8f44acb4",
    },
    FilePin {
        role: FileRole::Decoder,
        directory: "tok234-int8",
        name: "decoder.onnx",
        bytes: 36_747_983,
        sha256: "c89eb7138b889a4ddc2748ecdcd527e9598e940d44051422ae8a47cfa628d38b",
    },
    FilePin {
        role: FileRole::Joiner,
        directory: "tok234-int8",
        name: "joiner.onnx",
        bytes: 3_741_135,
        sha256: "fecfb0789ba68ae3469e03651494b37e00d0931a74de11e1f9db2e8f8d3e0699",
    },
    FilePin {
        role: FileRole::Tokens,
        directory: "tok234-int8",
        name: "tokens.txt",
        bytes: 48_569,
        sha256: "b487aafc9bd50b77593d1f7e1bc42d145cbe2ebca71280b8f54255870bab6db4",
    },
];

pub static PACKAGES: &[Package] = &[
    Package {
        id: "tok234-mini-int8",
        profile: Profile::Online,
        revision: "ed40b19adcbb690d77f89c5f696533fee06ec97d",
        repository: "Ray-Tala/Tok234-Mini",
        directory: "tok234-mini-int8",
        name: "Tok234 Mini INT8",
        license: "CC BY-NC-SA 4.0",
        languages: &["auto", "en", "en-NG", "pcm", "ha", "ig", "yo"],
        regional_languages: &["en-NG", "pcm", "ha", "ig", "yo"],
        files: MINI_FILES,
    },
    Package {
        id: "tok234-large-int8",
        profile: Profile::Windowed,
        revision: "efa0d2da668cd3962e3e03ea22381c2562d61021",
        repository: "Ray-Tala/Tok234",
        directory: "tok234-int8",
        name: "Tok234 Large INT8",
        license: "CC BY-NC-SA 4.0",
        languages: &["auto", "en", "en-NG", "pcm", "ha", "ig", "yo"],
        regional_languages: &["en-NG", "pcm", "ha", "ig", "yo"],
        files: LARGE_FILES,
    },
];

pub fn find(id: &str) -> Option<&'static Package> {
    PACKAGES.iter().find(|package| package.id == id)
}

impl Package {
    pub fn digest(&self) -> String {
        let mut hash = sha2::Sha256::new();
        use sha2::Digest;
        hash.update(b"bigbud-voice-package-v1\0");
        hash_field(&mut hash, self.profile.contract().as_bytes());
        for value in [
            self.id,
            self.profile.as_str(),
            self.repository,
            self.revision,
            self.directory,
            self.name,
            self.license,
        ] {
            hash_field(&mut hash, value.as_bytes());
        }
        for list in [self.languages, self.regional_languages] {
            hash.update((list.len() as u64).to_be_bytes());
            for language in list {
                hash_field(&mut hash, language.as_bytes());
            }
        }
        for file in self.files {
            hash_field(&mut hash, file.role.as_str().as_bytes());
            hash_field(&mut hash, file.directory.as_bytes());
            hash_field(&mut hash, file.name.as_bytes());
            hash.update(file.bytes.to_be_bytes());
            hash_field(&mut hash, file.sha256.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }

    pub fn bytes(&self) -> u64 {
        self.files
            .iter()
            .fold(0_u64, |total, file| total.saturating_add(file.bytes))
    }

    pub fn supports(&self, language: &str) -> bool {
        let Some(normalized) = normalize_language(language) else {
            return false;
        };
        self.languages.iter().any(|supported| {
            let supported = supported.to_ascii_lowercase();
            normalized == supported
                || (supported != "auto"
                    && !supported.contains('-')
                    && normalized
                        .strip_prefix(&supported)
                        .is_some_and(|tail| tail.starts_with('-')))
        })
    }

    pub fn regional(&self, language: &str) -> bool {
        let Some(normalized) = normalize_language(language) else {
            return false;
        };
        self.regional_languages.iter().any(|regional| {
            let regional = regional.to_ascii_lowercase();
            if regional.contains('-') {
                normalized == regional
            } else {
                normalized == regional
                    || normalized
                        .strip_prefix(&regional)
                        .is_some_and(|tail| tail.starts_with('-'))
            }
        })
    }

    pub fn metadata(&self, installed: bool, external: bool) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "repository": self.repository,
            "revision": self.revision,
            "bytes": self.bytes(),
            "sha256": self.digest(),
            "live": self.profile == Profile::Online,
            "languages": self.languages,
            "license": self.license,
            "installed": installed,
            "external": external,
            "directory": self.directory,
            "previewMode": self.profile.preview_mode(),
            "minFreeRam": self.profile.min_free_ram(),
            "files": self.files.iter().map(|file| json!({
                "role": file.role.as_str(),
                "filename": file.filename(),
                "bytes": file.bytes,
                "sha256": file.sha256,
            })).collect::<Vec<_>>(),
        })
    }

    pub fn install(
        &self,
        root: &Path,
        probe: impl FnOnce(&Path) -> io::Result<()>,
    ) -> io::Result<()> {
        lifecycle::install(self, root, probe)
    }

    pub fn remove(&self, root: &Path) -> io::Result<()> {
        lifecycle::remove(self, root)
    }

    pub fn discover(&self, root: &Path, approved: &[String]) -> Option<(PathBuf, bool)> {
        lifecycle::discover(self, root, approved)
    }

    pub fn verify(&self, dir: &Path) -> io::Result<()> {
        lifecycle::verify(self, dir)
    }
}

fn normalize_language(language: &str) -> Option<String> {
    let normalized = language.trim().replace('_', "-").to_ascii_lowercase();
    if normalized.is_empty()
        || normalized.split('-').any(|part| {
            part.is_empty()
                || part.len() > 8
                || !part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
    {
        None
    } else {
        Some(normalized)
    }
}

fn hash_field(hash: &mut sha2::Sha256, value: &[u8]) {
    use sha2::Digest;
    hash.update((value.len() as u64).to_be_bytes());
    hash.update(value);
}
