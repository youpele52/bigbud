//! Update choices the user already made in each tool. Read, never changed.

use crate::context::Context;
use crate::evidence::read_text;
use serde_json::Value;

/// A missing file means defaults. An unreadable one means the user's choice is unknown.
fn load(context: &Context, relative: &str) -> Result<Value, &'static str> {
    let Some(path) = context.in_home(relative) else {
        return Ok(Value::Null);
    };
    if path.symlink_metadata().is_err() {
        return Ok(Value::Null);
    }
    path.canonicalize()
        .ok()
        .and_then(|path| read_text(&path))
        .and_then(|text| serde_json::from_str(&without_comments(&text)).ok())
        .ok_or("settings_unreadable")
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_f64() != Some(0.0),
        Some(Value::String(value)) => !matches!(
            value.to_ascii_lowercase().as_str(),
            "" | "0" | "false" | "no" | "off"
        ),
        _ => false,
    }
}

/// Claude Code's channel, and whether the user turned its updates off.
pub(super) fn claude(context: &Context) -> Result<(String, bool), &'static str> {
    let settings = load(context, ".claude/settings.json")?;
    let state = load(context, ".claude.json")?;
    let channel = settings
        .get("autoUpdatesChannel")
        .and_then(Value::as_str)
        .unwrap_or("latest");
    if !matches!(channel, "latest" | "stable") {
        return Err("custom_channel");
    }
    let disabled = ["DISABLE_UPDATES", "DISABLE_AUTOUPDATER"]
        .iter()
        .any(|name| truthy(settings.pointer(&format!("/env/{name}"))))
        || (state.get("autoUpdates") == Some(&Value::Bool(false))
            && state.get("autoUpdatesProtectedForNative") != Some(&Value::Bool(true)));
    Ok((channel.to_owned(), disabled))
}

pub(super) fn copilot_disabled(context: &Context) -> Result<bool, &'static str> {
    any_false(
        context,
        &[".copilot/config.json", ".copilot/settings.json"],
        "autoUpdate",
    )
}

pub(super) fn opencode_disabled(context: &Context) -> Result<bool, &'static str> {
    any_false(
        context,
        &[
            ".config/opencode/opencode.json",
            ".config/opencode/opencode.jsonc",
        ],
        "autoupdate",
    )
}

fn any_false(context: &Context, files: &[&str], key: &str) -> Result<bool, &'static str> {
    for file in files {
        if load(context, file)?.get(key) == Some(&Value::Bool(false)) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Removes comments and trailing commas, which these tools accept in their settings.
fn without_comments(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut letters = text.chars().peekable();
    let mut quoted = false;
    while let Some(letter) = letters.next() {
        if quoted {
            output.push(letter);
            match letter {
                '\\' => output.extend(letters.next()),
                '"' => quoted = false,
                _ => {}
            }
            continue;
        }
        match (letter, letters.peek()) {
            ('/', Some('/')) => while letters.next_if(|next| *next != '\n').is_some() {},
            ('/', Some('*')) => {
                let mut previous = ' ';
                for next in letters.by_ref().skip(1) {
                    if previous == '*' && next == '/' {
                        break;
                    }
                    previous = next;
                }
            }
            ('}' | ']', _) => {
                let kept = output.trim_end().trim_end_matches(',').len();
                output.truncate(kept);
                output.push(letter);
            }
            _ => {
                quoted = letter == '"';
                output.push(letter);
            }
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::without_comments;

    #[test]
    fn comments_and_trailing_commas_do_not_change_values() {
        let text = r#"{ // note
            "url": "https://a//b", /* , } */ "autoupdate": false, "list": [1, 2,], }"#;
        let value: serde_json::Value =
            serde_json::from_str(&without_comments(text)).expect("plain JSON");
        assert_eq!(value["url"], "https://a//b");
        assert_eq!(value["autoupdate"], false);
        assert_eq!(value["list"][1], 2);
    }
}
