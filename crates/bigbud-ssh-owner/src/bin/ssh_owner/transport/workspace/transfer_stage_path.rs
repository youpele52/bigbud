use bigbud_remote_agent::workspace::names::{editable_component, editable_relative_path};

const STAGE_PREFIX: &str = ".bigbud-xfer-";
const STAGE_HEX_BYTES: usize = 32;

pub(super) fn valid(path: &str, transfer_stage: bool) -> bool {
    if !transfer_stage {
        return editable_relative_path(path);
    }
    if path.len() > bigbud_remote_agent::workspace::names::MAX_PATH_BYTES {
        return false;
    }
    let mut stages = 0;
    for component in path.split('/') {
        if component.starts_with(STAGE_PREFIX) {
            let suffix = component
                .as_bytes()
                .get(STAGE_PREFIX.len()..)
                .unwrap_or_default();
            if suffix.len() != STAGE_HEX_BYTES
                || !suffix
                    .iter()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(byte))
            {
                return false;
            }
            stages += 1;
            if stages > 1 {
                return false;
            }
        } else if !editable_component(component.as_bytes()) {
            return false;
        }
    }
    stages == 1
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn stage_exception_is_one_exact_component_and_preserves_d10_elsewhere() {
        let stage = ".bigbud-xfer-0123456789abcdef0123456789abcdef";
        assert!(!valid(stage, false));
        assert!(valid(&format!("parent/{stage}/file"), true));
        assert!(valid("ordinary/path/file", false));
        assert!(!valid("ordinary/path/file", true));
        let invalid = [
            ".bigbud-xfer-0123456789abcdef0123456789abcdeg/file".to_owned(),
            ".bigbud-other-0123456789abcdef0123456789abcdef/file".to_owned(),
            ".BIGBUD-xfer-0123456789abcdef0123456789abcdef/file".to_owned(),
            format!("{stage}/{stage}/file"),
            format!("{stage}/.BIGBUD-private/file"),
        ];
        for path in invalid {
            assert!(!valid(&path, true), "{path}");
        }
        assert!(valid("ordinary/path/file", false));
    }
}
