const MAX_JSON: usize = 256 * 1024;

pub(super) struct Formula {
    pub name: String,
    pub tap: String,
    pub version: String,
    pub digest: String,
    pub installed_version: Option<String>,
    pub pinned: bool,
    pub auto_updates: bool,
}

pub(super) fn parse_formula(data: &[u8], selected_version: &str) -> Result<Formula, &'static str> {
    if data.is_empty() || data.len() > MAX_JSON {
        return Err("Homebrew formula metadata is empty or oversized");
    }
    let root: serde_json::Value =
        serde_json::from_slice(data).map_err(|_| "Homebrew formula metadata is malformed")?;
    let formulas = root
        .get("formulae")
        .and_then(serde_json::Value::as_array)
        .ok_or("Homebrew formula metadata has no formula list")?;
    if formulas.len() != 1 {
        return Err("Homebrew formula metadata is ambiguous");
    }
    let item = formulas
        .first()
        .ok_or("Homebrew formula metadata is empty")?;
    let name = text(item, "name")?;
    let tap = text(item, "tap")?;
    let stable = item
        .get("versions")
        .and_then(|v| v.get("stable"))
        .and_then(serde_json::Value::as_str)
        .ok_or("Homebrew stable version is missing")?;
    validate_version(stable)?;
    let digest = item
        .get("urls")
        .and_then(|v| v.get("stable"))
        .and_then(|v| v.get("checksum"))
        .and_then(serde_json::Value::as_str)
        .ok_or("Homebrew stable formula checksum is missing")?;
    validate_digest(digest)?;
    let installed = item
        .get("installed")
        .and_then(serde_json::Value::as_array)
        .ok_or("Homebrew installed receipt metadata is missing")?;
    let mut matching_installs = installed.iter().filter_map(|record| {
        record
            .get("version")
            .and_then(serde_json::Value::as_str)
            .filter(|version| *version == selected_version)
    });
    let installed_version = matching_installs
        .next()
        .ok_or("selected Homebrew receipt version is absent from manager metadata")?;
    if matching_installs.next().is_some() {
        return Err("selected Homebrew receipt version has ambiguous installed records");
    }
    validate_version(installed_version)?;
    let pinned = item
        .get("pinned")
        .and_then(serde_json::Value::as_bool)
        .ok_or("Homebrew pin status is missing")?;
    // Homebrew supplies auto_updates for casks, not standard core formulae.
    let auto_updates = match item.get("auto_updates") {
        None => false,
        Some(value) => value.as_bool().ok_or("invalid auto-update metadata")?,
    };
    Ok(Formula {
        name: name.to_owned(),
        tap: tap.to_owned(),
        version: stable.to_owned(),
        digest: digest.to_owned(),
        installed_version: Some(installed_version.to_owned()),
        pinned,
        auto_updates,
    })
}

pub(super) fn require_single_formula_preview(
    data: &[u8],
    name: &str,
    installed: &Option<String>,
    candidate: &str,
) -> Result<(), &'static str> {
    if data.is_empty() || data.len() > MAX_JSON || data.contains(&0) {
        return Err("Homebrew upgrade preview is empty, malformed, or oversized");
    }
    let output = std::str::from_utf8(data).map_err(|_| "Homebrew upgrade preview is not UTF-8")?;
    let expected = format!(
        "{name} {} -> {candidate}",
        installed.as_deref().ok_or("installed version is missing")?
    );
    let mut found = false;
    for line in output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let line = line.strip_prefix("==> ").unwrap_or(line);
        let with_size = line
            .strip_prefix(&expected)
            .and_then(|tail| tail.strip_prefix(" ("))
            .and_then(|size| size.strip_suffix(')'))
            .is_some_and(|size| {
                let Some((number, unit)) = size.split_once(' ') else {
                    return false;
                };
                !number.is_empty()
                    && number.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                    && matches!(unit, "KB" | "MB" | "GB" | "KiB" | "MiB" | "GiB" | "B")
            });
        if line == expected || with_size {
            if found {
                return Err("Homebrew preview repeats the selected formula");
            }
            found = true;
        } else if line != "Would upgrade 1 outdated package:"
            && line != "Would upgrade 1 outdated package"
            && line != "Would upgrade 1 requested outdated package:"
        {
            return Err("Homebrew preview includes an unbounded or unknown package change");
        }
    }
    if found {
        Ok(())
    } else {
        Err("Homebrew preview does not prove exactly the selected formula change")
    }
}

pub(super) fn require_single_cask_preview(
    data: &[u8],
    token: &str,
    installed: Option<&String>,
    candidate: &str,
) -> Result<(), &'static str> {
    if data.is_empty() || data.len() > MAX_JSON || data.contains(&0) {
        return Err("Homebrew cask upgrade preview is empty, malformed, or oversized");
    }
    let output =
        std::str::from_utf8(data).map_err(|_| "Homebrew cask upgrade preview is not UTF-8")?;
    let expected = format!(
        "{token} {} -> {candidate}",
        installed.ok_or("installed cask version is missing")?
    );
    let mut found = false;
    for line in output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let line = line.strip_prefix("==> ").unwrap_or(line);
        if line == "Would upgrade 1 outdated package:"
            || line == "Would upgrade 1 outdated package"
            || line == "Would upgrade 1 requested outdated package:"
        {
            continue;
        }
        if line != expected {
            return Err("Homebrew preview includes an unbounded or unknown cask change");
        }
        if found {
            return Err("Homebrew preview repeats the selected cask");
        }
        found = true;
    }
    if found {
        Ok(())
    } else {
        Err("Homebrew preview does not prove exactly the selected cask change")
    }
}

fn text<'a>(value: &'a serde_json::Value, key: &str) -> Result<&'a str, &'static str> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .ok_or("Homebrew formula identity metadata is incomplete")
}

fn validate_version(value: &str) -> Result<(), &'static str> {
    let parts: Vec<_> = value.split('.').collect();
    if value.is_empty()
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("Homebrew formula version is not a stable numeric version");
    }
    Ok(())
}

pub(super) fn validate_digest(value: &str) -> Result<(), &'static str> {
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Homebrew stable formula checksum is not SHA-256");
    }
    Ok(())
}

pub(super) fn compare_versions(
    left: &str,
    right: &str,
) -> Result<std::cmp::Ordering, &'static str> {
    fn parse(value: &str) -> Result<Vec<u64>, &'static str> {
        let mut components = Vec::new();
        for part in value.split('.') {
            if part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|byte| byte.is_ascii_digit())
            {
                return Err("Homebrew version is not a stable numeric version");
            }
            components.push(
                part.parse()
                    .map_err(|_| "Homebrew version component is out of range")?,
            );
        }
        Ok(components)
    }
    let left = parse(left)?;
    let right = parse(right)?;
    for index in 0..left.len().max(right.len()) {
        let a = left.get(index).copied().unwrap_or(0);
        let b = right.get(index).copied().unwrap_or(0);
        match a.cmp(&b) {
            std::cmp::Ordering::Equal => {}
            ordering => return Ok(ordering),
        }
    }
    Ok(std::cmp::Ordering::Equal)
}
