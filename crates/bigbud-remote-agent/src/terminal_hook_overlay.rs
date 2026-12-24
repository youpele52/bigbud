//! Launch-scoped Claude overlay. Never mutates a user's configuration.
use serde_json::{Value, json};
use std::ffi::OsString;
use std::path::Path;

pub(crate) fn claude_settings(helper: &Path, args: &[OsString]) -> Option<Value> {
    if !helper.is_absolute()
        || args.iter().any(|arg| {
            arg.to_str()
                .is_none_or(|text| text == "--settings" || text.starts_with("--settings="))
        })
    {
        return None;
    }
    let command = super::helper_command(helper, "--terminal-hook-claude")?;
    let entry = || json!([{"hooks":[{"type":"command","command":command,"timeout":1}]}]);
    let prompt = json!([{"matcher":"permission_prompt","hooks":[{"type":"command","command":command,"timeout":1}]}]);
    Some(json!({"hooks":{
        "SessionStart": entry(),
        "UserPromptSubmit": entry(),
        "Stop": entry(),
        "StopFailure": entry(),
        "PermissionRequest": entry(),
        "Notification": prompt,
        "Interrupt": entry(),
        "PostToolUse": entry(),
        "PostToolUseFailure": entry(),
        "SessionEnd": entry(),
    }}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_replaces_user_settings_and_quotes_the_fixed_helper_path() {
        let helper = Path::new("/owned dir/it's native");
        for args in [
            vec!["--settings".into(), "settings.json".into()],
            vec!["--settings={}".into()],
        ] {
            assert!(claude_settings(helper, &args).is_none());
        }
        let value = claude_settings(helper, &["--resume".into(), "name".into()]);
        assert!(value.is_some());
        let Some(value) = value else { return };
        assert_eq!(
            value
                .pointer("/hooks/Stop/0/hooks/0/command")
                .and_then(Value::as_str),
            Some("'/owned dir/it'\"'\"'s native' --terminal-hook-claude")
        );
        for name in ["PermissionRequest", "Interrupt"] {
            assert_eq!(
                value.pointer(&format!("/hooks/{name}")),
                value.pointer("/hooks/Stop")
            );
        }
        assert!(claude_settings(Path::new("relative"), &[]).is_none());
    }
}
