use bigbud_voice::artifacts::ARTIFACTS;
use bigbud_voice::catalog::discovery::model_description;
use bigbud_voice::packages::PACKAGES;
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
                .filter(|a| !a.is_detector())
                .map(move |a| (*target, a.id))
        })
        .collect()
}

fn verify(rows: &[Value]) -> Result<(), String> {
    let mut missing = expected();
    let recognizers = ARTIFACTS.iter().filter(|a| !a.is_detector()).count();
    if recognizers == 0 || missing.len() != TARGETS.len() * recognizers {
        return Err("Empty or ambiguous qualification catalogue".into());
    }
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
            || text("engine") != Some(artifact.engine_id())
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

fn verify_packages(target: &str, rows: &[Value]) -> Result<(), String> {
    if !TARGETS.iter().any(|(known, _)| *known == target) {
        return Err(format!("Unknown qualification target: {target}"));
    }
    if rows.len() != PACKAGES.len() {
        return Err(format!(
            "Expected exactly {} pinned package rows",
            PACKAGES.len()
        ));
    }
    let mut found = BTreeSet::new();
    let mut signed_binary = None;
    let mut target_binary_pins = None;
    for (index, row) in rows.iter().enumerate() {
        let invalid = || format!("Invalid package evidence in row {}", index + 1);
        let text = |key: &str| row.get(key).and_then(Value::as_str);
        let package_id = text("package").ok_or_else(invalid)?;
        let package = PACKAGES
            .iter()
            .find(|package| package.id == package_id)
            .ok_or_else(invalid)?;
        let metadata = package.metadata(false, false);
        let binary = text("signedBinarySha256").filter(|value| digest(value));
        let target_hashes = row.get("targetBinarySha256s");
        let target_hashes_valid = target_hashes
            .and_then(Value::as_object)
            .is_some_and(|hashes| {
                let values = hashes
                    .values()
                    .filter_map(Value::as_str)
                    .collect::<BTreeSet<_>>();
                hashes
                    .keys()
                    .all(|name| TARGETS.iter().any(|(known, _)| name == known))
                    && values.iter().all(|value| digest(value))
                    && values.len() == hashes.len()
                    && binary.is_some_and(|value| {
                        hashes.get(target).and_then(Value::as_str) == Some(value)
                    })
            });
        if !found.insert(package_id)
            || text("target") != Some(target)
            || text("packageSha256") != Some(package.digest().as_str())
            || text("engine") != Some(package.profile.contract())
            || text("runtime") != Some("sherpa-onnx/2.0.4")
            || text("previewMode") != metadata.get("previewMode").and_then(Value::as_str)
            || !text("fixtureSha256").is_some_and(digest)
            || !text("reportSha256").is_some_and(digest)
            || binary.is_none()
            || !target_hashes_valid
            || signed_binary.is_some_and(|previous| Some(previous) != binary)
            || target_binary_pins.is_some_and(|previous| Some(previous) != target_hashes)
            || row
                .get("previewUpdates")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                < 2
            || ![
                "signed",
                "installed",
                "offlineRestart",
                "removal",
                "attribution",
                "profilePassed",
                "tailPassed",
            ]
            .iter()
            .all(|key| row.get(key).and_then(Value::as_bool) == Some(true))
        {
            return Err(invalid());
        }
        signed_binary = binary;
        target_binary_pins = target_hashes;
    }
    if found.len() != PACKAGES.len() {
        return Err("Missing a pinned package profile".into());
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let (package_target, file) = match args.as_slice() {
        [flag, target, file] if flag == "--packages" => (
            Some(target.to_str().ok_or("Invalid target argument")?),
            file,
        ),
        [file] => (None, file),
        _ => return Err("Expected [--packages TARGET] EVIDENCE_JSON".into()),
    };
    let mut bytes = Vec::new();
    std::fs::File::open(file)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Evidence exceeds 1 MiB".into());
    }
    let rows: Vec<Value> = serde_json::from_slice(&bytes)?;
    if let Some(target) = package_target {
        verify_packages(target, &rows)?;
        println!(
            "{} pinned package profiles qualified for explicit target {target}; review detailed source reports separately.",
            rows.len()
        );
    } else {
        verify(&rows)?;
        println!(
            "{} native CPU cells and required GPU rows present. Review source reports, browser, Apple Speech and ranking evidence separately.",
            rows.len()
        );
    }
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
            let mut row=json!({"target":target,"model":model,"language":language,"sha256":artifact.sha256,"revision":artifact.revision,"packageSha256":"a".repeat(64),"fixtureSha256":"b".repeat(64),"reportSha256":"c".repeat(64),"engine":artifact.engine_id(),"osBuild":"fixture","cpu":"fixture","gpu":"fixture","driver":"fixture","peakBytes":100,"ramBytes":200,"passed":1,"fixtures":1,"liveBackend":if target=="macos-arm64" {"metal"}else{"vulkan"},"previewUpdates":2,"sustainedSeconds":300,"livePassed":true});
            for key in CHECKS {row.as_object_mut().unwrap().insert(key.into(),json!(true));}
            row
        }).collect()
    }
    #[test]
    fn rejects_pooled_counts_and_stale_or_failed_cells() {
        let mut rows = complete();
        assert!(rows.len() >= 80);
        rows.reverse();
        assert_eq!(verify(&rows), Ok(()));
        let last = rows.pop().unwrap();
        assert!(verify(&rows).is_err());
        rows.push(rows.first().unwrap().clone());
        assert!(verify(&rows).is_err());
        rows.pop();
        for (key, value) in [
            ("sha256", json!("bad")),
            ("engine", json!("wrong-runtime")),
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

    fn complete_packages(target: &str) -> Vec<Value> {
        let target_binary = TARGETS
            .iter()
            .enumerate()
            .map(|(index, (name, _))| {
                (
                    (*name).to_owned(),
                    json!(char::from(b'a' + index as u8).to_string().repeat(64)),
                )
            })
            .collect::<serde_json::Map<_, _>>();
        PACKAGES
            .iter()
            .map(|package| {
                json!({
                    "target": target,
                    "package": package.id,
                    "packageSha256": package.digest(),
                    "engine": package.profile.contract(),
                    "runtime": "sherpa-onnx/2.0.4",
                    "previewMode": package.metadata(false, false).get("previewMode"),
                    "previewUpdates": 2,
                    "signedBinarySha256": target_binary.get(target).unwrap(),
                    "targetBinarySha256s": target_binary,
                    "signed": true,
                    "installed": true,
                    "offlineRestart": true,
                    "removal": true,
                    "attribution": true,
                    "profilePassed": true,
                    "tailPassed": true,
                    "fixtureSha256": "a".repeat(64),
                    "reportSha256": "b".repeat(64),
                })
            })
            .collect()
    }

    #[test]
    fn package_qualification_is_explicit_target_bound_and_complete() {
        let rows = complete_packages("linux-x64");
        assert_eq!(verify_packages("linux-x64", &rows), Ok(()));
        let mut single_target = rows.clone();
        for row in &mut single_target {
            row.get_mut("targetBinarySha256s")
                .unwrap()
                .as_object_mut()
                .unwrap()
                .retain(|name, _| name == "linux-x64");
        }
        assert_eq!(verify_packages("linux-x64", &single_target), Ok(()));
        assert!(verify_packages("unknown-target", &rows).is_err());
        assert!(verify_packages("macos-arm64", &rows).is_err());
        assert!(verify_packages("linux-x64", &rows[..1]).is_err());
        let mut failed_profile = rows.clone();
        failed_profile
            .first_mut()
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("profilePassed".into(), json!(false));
        assert!(verify_packages("linux-x64", &failed_profile).is_err());
        let mut duplicate_target_binary = rows.clone();
        let signed_targets = duplicate_target_binary
            .get_mut(1)
            .unwrap()
            .get_mut("targetBinarySha256s")
            .unwrap()
            .as_object_mut()
            .unwrap();
        let linux_hash = signed_targets.get("linux-x64").unwrap().clone();
        signed_targets.insert("macos-x64".into(), linux_hash);
        assert!(verify_packages("linux-x64", &duplicate_target_binary).is_err());
        let mut mixed_binary = rows.clone();
        mixed_binary
            .get_mut(1)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("signedBinarySha256".into(), json!("e".repeat(64)));
        assert!(verify_packages("linux-x64", &mixed_binary).is_err());
        let mut stale_pin = rows;
        stale_pin
            .first_mut()
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("packageSha256".into(), json!("c".repeat(64)));
        assert!(verify_packages("linux-x64", &stale_pin).is_err());
    }
}
