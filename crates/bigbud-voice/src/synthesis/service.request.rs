use super::text::ReadingOptions;
use serde_json::{Value, json};

#[path = "platform.resolution.rs"]
mod resolution;

pub(super) const MAX_TEXT_BYTES: usize = 64 * 1024;

pub(super) struct SpeakRequest {
    pub id: String,
    pub text: String,
    pub offset: usize,
    pub finished: bool,
    pub voice: Option<String>,
    pub language: String,
    pub rate: f32,
    pub options: ReadingOptions,
}

pub(super) enum Request {
    RuntimeProbe,
    Voices(Option<String>),
    Speak(SpeakRequest),
}

pub(super) fn parse(value: &Value) -> Result<Request, Option<String>> {
    match value.get("type").and_then(Value::as_str) {
        Some("runtime-probe") if value.as_object().is_some_and(|fields| fields.len() == 1) => {
            Ok(Request::RuntimeProbe)
        }
        Some("voices") => match value.get("language") {
            None => Ok(Request::Voices(None)),
            Some(Value::String(language)) if valid_language(language) => {
                Ok(Request::Voices(Some(language.clone())))
            }
            _ => Err(None),
        },
        Some("speak") => parse_speak(value).map(Request::Speak),
        _ => Err(None),
    }
}

fn valid_language(language: &str) -> bool {
    language.len() <= 128
        && language
            .split(['-', '_'])
            .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric()))
}

pub(super) fn inventory(language: Option<&str>) -> Value {
    let mut voices = super::platform::voices();
    let resolved = language.map(|locale| resolution::resolve(&voices, locale));
    for voice in &mut voices {
        if let Some(fields) = voice.as_object_mut() {
            let _internal = fields.remove("preferred");
        }
    }
    match resolved {
        Some(id) => json!({"type":"voices", "voices":voices, "defaultVoiceId":id}),
        None => json!({"type":"voices", "voices":voices}),
    }
}

fn parse_speak(value: &Value) -> Result<SpeakRequest, Option<String>> {
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| valid_uuid(id))
        .ok_or(None)?
        .to_owned();
    let text = value
        .get("text")
        .and_then(Value::as_str)
        .filter(|text| text.len() <= MAX_TEXT_BYTES)
        .ok_or(Some(id.clone()))?
        .to_owned();
    let offset = value
        .get("offset")
        .and_then(Value::as_u64)
        .and_then(|offset| usize::try_from(offset).ok())
        .filter(|offset| *offset <= text.len() && text.is_char_boundary(*offset))
        .ok_or(Some(id.clone()))?;
    let finished = value
        .get("final")
        .and_then(Value::as_bool)
        .ok_or(Some(id.clone()))?;
    let voice = match value.get("voice") {
        Some(Value::Null) => None,
        Some(Value::String(voice)) if !voice.is_empty() && voice.len() <= 512 => {
            Some(voice.clone())
        }
        _ => return Err(Some(id)),
    };
    let language = value
        .get("language")
        .and_then(Value::as_str)
        .filter(|language| valid_language(language))
        .ok_or(Some(id.clone()))?
        .to_owned();
    let rate = value
        .get("rate")
        .and_then(Value::as_f64)
        .filter(|rate| rate.is_finite() && (0.5..=2.0).contains(rate))
        .ok_or(Some(id.clone()))? as f32;
    let include_code = boolean(value, "includeCode").ok_or(Some(id.clone()))?;
    let inline = match value.get("includeInlineCode") {
        None => include_code,
        Some(flag) => flag.as_bool().ok_or(Some(id.clone()))?,
    };
    let include_paths = boolean(value, "includePaths").ok_or(Some(id.clone()))?;
    let include_urls = boolean(value, "includeUrls").ok_or(Some(id.clone()))?;

    // Only the validated voice ID can select a pack. Never accept renderer paths.
    if value.get("pack").is_some() || value.get("speaker").is_some() {
        return Err(Some(id));
    }

    Ok(SpeakRequest {
        id,
        text,
        offset,
        finished,
        voice,
        language,
        rate,
        options: ReadingOptions {
            blocks: include_code,
            inline,
            paths: include_paths,
            urls: include_urls,
        },
    })
}

fn boolean(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool)
}

fn valid_uuid(value: &str) -> bool {
    if value.len() != 36 {
        return false;
    }
    value.bytes().enumerate().all(|(index, byte)| {
        if [8, 13, 18, 23].contains(&index) {
            byte == b'-'
        } else {
            byte.is_ascii_hexdigit()
        }
    })
}

pub(super) fn response(
    request: SpeakRequest,
    flush: bool,
    playback: &mut super::platform::Playback,
) -> Value {
    let SpeakRequest {
        id,
        text,
        offset,
        finished,
        voice,
        language,
        rate,
        options,
    } = request;
    match super::text::next_phrase(&text, offset, finished, flush, options) {
        None if finished => json!({"type":"done","id":id,"offset":text.len()}),
        None => json!({"type":"waiting","id":id}),
        Some((phrase, next_offset)) => {
            if next_offset <= offset
                || next_offset > text.len()
                || !text.is_char_boundary(next_offset)
            {
                return error(Some(&id));
            }
            if phrase.trim().is_empty() {
                return json!({"type":"spoken","id":id,"offset":next_offset});
            }
            let Some(selected) =
                voice.or_else(|| resolution::resolve(&super::platform::voices(), &language))
            else {
                return error(Some(&id));
            };
            let result = playback.speak(Some(&selected), &language, &phrase, rate);
            match result {
                Ok(()) => json!({"type":"spoken","id":id,"offset":next_offset}),
                Err(_) => error(Some(&id)),
            }
        }
    }
}

pub(super) fn error(id: Option<&str>) -> Value {
    match id {
        Some(id) => json!({"type":"error","id":id,"message":"speech request unavailable"}),
        None => json!({"type":"error","message":"speech request unavailable"}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_code_is_independent_and_legacy_requests_keep_their_combined_flag() {
        let mut frame = json!({"type":"speak", "id":"00000000-0000-4000-8000-000000000001", "text":"`main`", "offset":0,"final":true,"voice":null,"language":"en","rate":1,"includePaths":false,"includeUrls":false,"includeCode":false});
        for blocks in [false, true] {
            frame["includeCode"] = json!(blocks);
            let legacy = parse_speak(&frame).unwrap();
            assert_eq!(legacy.options.inline, blocks);
        }
        frame["includeInlineCode"] = json!(false);
        let parsed = parse_speak(&frame).unwrap();
        assert!(parsed.options.blocks);
        assert!(!parsed.options.inline);
        frame["includeInlineCode"] = json!("true");
        assert!(parse_speak(&frame).is_err());
    }

    #[test]
    fn accepts_only_path_free_runtime_probes() {
        assert!(matches!(
            parse(&json!({"type":"runtime-probe"})),
            Ok(Request::RuntimeProbe)
        ));
        for key in ["root", "packRoot", "path", "runtime", "model", "voice"] {
            assert!(parse(&json!({"type":"runtime-probe",(key):"untrusted"})).is_err());
        }
    }

    #[test]
    fn accepts_legacy_inventory_and_checks_language_before_native_lookup() {
        assert!(matches!(
            parse(&json!({"type":"voices"})),
            Ok(Request::Voices(None))
        ));
        assert!(
            matches!(parse(&json!({"type":"voices","language":"en_NG"})), Ok(Request::Voices(Some(locale))) if locale == "en_NG")
        );
        for invalid in [
            json!(null),
            json!(false),
            json!(""),
            json!("en--GB"),
            json!("en\0"),
            json!("a".repeat(129)),
        ] {
            assert!(parse(&json!({"type":"voices","language":invalid})).is_err());
        }
    }
}
