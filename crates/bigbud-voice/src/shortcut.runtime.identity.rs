use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn create_epoch() -> Result<String, Box<dyn std::error::Error>> {
    let nanos = match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_nanos(),
        Err(error) => return Err(Box::new(error)),
    };
    Ok(format!("{}-{nanos}", std::process::id()))
}

pub(super) fn valid_activation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}
