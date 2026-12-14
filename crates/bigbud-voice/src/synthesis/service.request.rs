use serde_json::{Value, json};

pub(super) const MAX_TEXT_BYTES: usize = 64 * 1024;

pub(super) struct SpeakRequest {
    pub id: String,
    pub text: String,
    pub offset: usize,
    pub finished: bool,
    pub voice: Option<String>,
    pub language: String,
    pub rate: f32,
    pub include_code: bool,
    pub include_paths: bool,
    pub include_urls: bool,
}

pub(super) enum Request {
    Voices,
    Speak(SpeakRequest),
}

pub(super) fn parse(value: &Value) -> Result<Request, Option<String>> {
    match value.get("type").and_then(Value::as_str) {
        Some("voices") => Ok(Request::Voices),
        Some("speak") => parse_speak(value).map(Request::Speak),
        _ => Err(None),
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
        .filter(|language| {
            !language.is_empty() && language.len() <= 128 && !language.contains('\0')
        })
        .ok_or(Some(id.clone()))?
        .to_owned();
    let rate = value
        .get("rate")
        .and_then(Value::as_f64)
        .filter(|rate| rate.is_finite() && (0.5..=2.0).contains(rate))
        .ok_or(Some(id.clone()))? as f32;
    let include_code = boolean(value, "includeCode").ok_or(Some(id.clone()))?;
    let include_paths = boolean(value, "includePaths").ok_or(Some(id.clone()))?;
    let include_urls = boolean(value, "includeUrls").ok_or(Some(id.clone()))?;

    // Neural packs and speaker selection are deliberately unsupported until
    // their runtime and assets have been approved.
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
        include_code,
        include_paths,
        include_urls,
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

pub(super) fn response(request: SpeakRequest) -> Value {
    let SpeakRequest {
        id,
        text,
        offset,
        finished,
        voice,
        language,
        rate,
        include_code,
        include_paths,
        include_urls,
    } = request;
    match super::text::next_phrase(
        &text,
        offset,
        finished,
        include_code,
        include_paths,
        include_urls,
    ) {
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
            let result = super::platform::speak(voice.as_deref(), &language, &phrase, rate);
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
