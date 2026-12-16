use super::{FileRole, Package};
use crate::catalog::{reserved_device_name, valid_language, valid_repository};
use std::collections::HashSet;

fn pin(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && !reserved_device_name(s)
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

pub fn validate(packages: &[Package]) -> bool {
    let mut ids = crate::artifacts::ARTIFACTS
        .iter()
        .map(|a| a.id.to_ascii_lowercase())
        .collect::<HashSet<_>>();
    ids.extend([String::from("apple-speech"), String::from("voice-runtime")]);
    packages.len() <= 32
        && packages.iter().all(|p| {
            let mut languages = HashSet::new();
            identifier(p.id)
                && ids.insert(p.id.to_ascii_lowercase())
                && identifier(p.directory)
                && valid_repository(p.repository)
                && p.repository.len() <= 200
                && pin(p.revision, 40)
                && !p.name.trim().is_empty()
                && p.name.len() <= 128
                && !p.license.trim().is_empty()
                && p.license.len() <= 128
                && !p.languages.is_empty()
                && p.languages.len() <= 128
                && p.languages.iter().all(|l| {
                    l.len() <= 16
                        && valid_language(l)
                        && !l.bytes().any(|b| b.is_ascii_digit())
                        && languages.insert(l.to_ascii_lowercase())
                })
                && p.regional_languages.len() <= p.languages.len()
                && p.regional_languages
                    .iter()
                    .all(|l| p.languages.contains(l) && !l.eq_ignore_ascii_case("auto"))
                && p.files.len() == 4
                && [
                    FileRole::Encoder,
                    FileRole::Decoder,
                    FileRole::Joiner,
                    FileRole::Tokens,
                ]
                .iter()
                .all(|r| {
                    p.files.iter().any(|f| {
                        f.role == *r
                            && f.name == r.filename()
                            && f.directory == p.directory
                            && (1..4_000_000_000).contains(&f.bytes)
                            && pin(f.sha256, 64)
                    })
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packages::PACKAGES;
    #[test]
    fn synthetic_variant_uses_only_metadata() {
        assert!(validate(PACKAGES));
        let mut registry = PACKAGES.to_vec();
        let mut third = registry[0];
        third.id = "fixture-three";
        third.repository = "example/other";
        third.revision = "7777777777777777777777777777777777777777";
        registry.push(third);
        assert!(validate(&registry));
        assert_ne!(third.digest(), registry[0].digest());
        assert!(third.supports("en-NG"));
        registry[2].id = "WHISPER";
        assert!(!validate(&registry));
        third.directory = "../path";
        assert!(!validate(&[third]));
        let mut broken = PACKAGES[0];
        broken.files = &broken.files[..3];
        assert!(!validate(&[broken]));
    }
}
