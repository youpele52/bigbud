use bigbud_voice::artifacts::ARTIFACTS;
use bigbud_voice::catalog::discovery::model_description;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;

const TARGETS: [(&str, Option<&str>); 4] = [
    ("macos-arm64", Some("metal")),
    ("macos-x64", None),
    ("windows-x64", Some("vulkan")),
    ("linux-x64", Some("vulkan")),
];
const CHECKS: [&str; 8] = [
    "native",
    "signed",
    "download",
    "attribution",
    "cpuLoad",
    "offlineRestart",
    "switch",
    "removal",
];
const MAX_BYTES: u64 = 1 << 20;

fn digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn expected() -> BTreeSet<(&'static str, &'static str)> {
    TARGETS
        .iter()
        .flat_map(|(target, _)| {
            ARTIFACTS
                .iter()
                .filter(|a| a.id != "speech-detector")
                .map(move |a| (*target, a.id))
        })
        .collect()
}

fn verify(rows: &[Value]) -> Result<(), String> {
    let mut missing = expected();
    if rows.len() > missing.len() {
        return Err(format!(
            "Expected exactly {} distinct CPU cells",
            missing.len()
        ));
    }
    let mut builds = BTreeMap::new();
    for (index, row) in rows.iter().enumerate() {
        let invalid = || format!("Invalid or incomplete evidence in row {}", index + 1);
        let text = |key: &str| {
            row.get(key)
                .and_then(Value::as_str)
                .filter(|v| !v.trim().is_empty())
        };
        let number = |key: &str| row.get(key).and_then(Value::as_u64).unwrap_or_default();
        let target = text("target").ok_or_else(invalid)?;
        let id = text("model").ok_or_else(invalid)?;
        if !missing.remove(&(target, id)) {
            return Err(format!("Duplicate or unknown cell at row {}", index + 1));
        }
        let artifact = ARTIFACTS.iter().find(|a| a.id == id).ok_or_else(invalid)?;
        let package = text("packageSha256")
            .filter(|s| digest(s))
            .ok_or_else(invalid)?;
        if builds
            .insert(target, package)
            .is_some_and(|previous| previous != package)
        {
            return Err(format!("Mixed package versions for {target}"));
        }
        let (_, languages, live, _) = model_description(id);
        let language = text("language").ok_or_else(invalid)?;
        if text("sha256") != Some(artifact.sha256)
            || text("revision") != Some(artifact.revision)
            || text("engine") != Some("transcribe-cpp-0.6.0")
            || !text("fixtureSha256").is_some_and(digest)
            || !text("reportSha256").is_some_and(digest)
            || !["osBuild", "cpu", "gpu", "driver"]
                .iter()
                .all(|key| text(key).is_some())
            || !(languages.contains(&language)
                || (languages.contains(&"*")
                    && (2..=3).contains(&language.len())
                    && language.bytes().all(|b| b.is_ascii_lowercase())))
            || !CHECKS
                .iter()
                .all(|key| row.get(key).and_then(Value::as_bool) == Some(true))
            || number("peakBytes") == 0
            || number("peakBytes") > number("ramBytes")
            || number("passed") == 0
            || number("passed") != number("fixtures")
        {
            return Err(invalid());
        }
        if live
            && let Some(backend) = TARGETS
                .iter()
                .find(|(t, _)| *t == target)
                .and_then(|(_, gpu)| *gpu)
            && (text("liveBackend") != Some(backend)
                || number("previewUpdates") < 2
                || number("sustainedSeconds") < 300
                || row.get("livePassed").and_then(Value::as_bool) != Some(true))
        {
            return Err(format!("Missing {backend} live evidence for {target}/{id}"));
        }
    }
    if !missing.is_empty() {
        return Err(format!(
            "{} missing CPU cells: {}",
            missing.len(),
            missing
                .into_iter()
                .map(|(target, id)| format!("{target}/{id}"))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let file = std::env::args_os()
        .nth(1)
        .ok_or("Expected a local evidence JSON file")?;
    let mut bytes = Vec::new();
    std::fs::File::open(file)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Evidence exceeds 1 MiB".into());
    }
    let rows: Vec<Value> = serde_json::from_slice(&bytes)?;
    verify(&rows)?;
    println!(
        "{} native CPU cells and required GPU rows present. Review source reports, browser, Apple Speech and ranking evidence separately.",
        rows.len()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn complete() -> Vec<Value> {
        expected().into_iter().map(|(target,model)| {
            let artifact=ARTIFACTS.iter().find(|a|a.id==model).unwrap();
            let language=model_description(model).1.first().copied().filter(|s| *s!="*").unwrap_or("en");
            let mut row=json!({"target":target,"model":model,"language":language,"sha256":artifact.sha256,"revision":artifact.revision,"packageSha256":"a".repeat(64),"fixtureSha256":"b".repeat(64),"reportSha256":"c".repeat(64),"engine":"transcribe-cpp-0.6.0","osBuild":"fixture","cpu":"fixture","gpu":"fixture","driver":"fixture","peakBytes":100,"ramBytes":200,"passed":1,"fixtures":1,"liveBackend":if target=="macos-arm64" {"metal"}else{"vulkan"},"previewUpdates":2,"sustainedSeconds":300,"livePassed":true});
            for key in CHECKS {row.as_object_mut().unwrap().insert(key.into(),json!(true));}
            row
        }).collect()
    }
    #[test]
    fn rejects_pooled_counts_and_stale_or_failed_cells() {
        let mut rows = complete();
        assert_eq!(rows.len(), 22 * TARGETS.len());
        rows.reverse();
        assert_eq!(verify(&rows), Ok(()));
        let last = rows.pop().unwrap();
        assert!(verify(&rows).is_err());
        rows.push(rows.first().unwrap().clone());
        assert!(verify(&rows).is_err());
        rows.pop();
        for (key, value) in [
            ("sha256", json!("bad")),
            ("offlineRestart", json!(false)),
            ("passed", json!(0)),
            ("packageSha256", json!("d".repeat(64))),
        ] {
            let mut changed = last.clone();
            changed.as_object_mut().unwrap().insert(key.into(), value);
            rows.push(changed);
            assert!(verify(&rows).is_err());
            rows.pop();
        }
    }
    #[test]
    fn rejects_missing_live_results() {
        let mut rows = complete();
        for row in &mut rows {
            row.as_object_mut().unwrap().remove("livePassed");
        }
        assert!(verify(&rows).unwrap_err().contains("live evidence"));
    }
}
