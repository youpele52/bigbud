use crate::artifacts::ARTIFACTS;
use crate::catalog::discovery::FoundArtifact;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

const RESERVE: u64 = 256 << 20;

struct Measurement {
    digest: &'static str,
    engine: &'static str,
    target: (&'static str, &'static str),
    tier_gib: u64,
    language: &'static str,
    corpus: &'static str,
    samples_per_language: u32,
    failures: u32,
    error_ppm: u32,
    p95_ms: u32,
    peak_ram: u64,
    install_overhead: u64,
    live_passed: bool,
}

impl Measurement {
    fn matches(&self, artifact: &crate::catalog::Artifact) -> bool {
        self.digest == artifact.sha256 && self.engine == artifact.engine_id()
    }
}

// Only reviewed, comparable CPU measurements belong here. Unknown accelerators use the CPU baseline.
const MEASUREMENTS: &[Measurement] = &[];

struct Candidate<'a> {
    id: &'static str,
    installed: bool,
    remaining: u64,
    result: &'a Measurement,
}

struct Profile<'a> {
    target: (&'a str, &'a str),
    tier_gib: u64,
    language: &'a str,
    free_ram: u64,
    free_disk: u64,
    prefer_live: bool,
    selected: Option<&'a str>,
}

fn choose(profile: &Profile<'_>, mut pool: Vec<Candidate<'_>>) -> Option<&'static str> {
    pool.retain(|candidate| {
        let row = candidate.result;
        let ram_limit = profile.free_ram.saturating_mul(4) / 5;
        let space = candidate
            .remaining
            .saturating_add(row.install_overhead)
            .saturating_add(RESERVE);
        row.target == profile.target
            && row.tier_gib == profile.tier_gib
            && row.language == profile.language
            && !row.corpus.is_empty()
            && row.samples_per_language >= 30
            && row.failures == 0
            && row.peak_ram > 0
            && row.peak_ram <= ram_limit
            && row.p95_ms > 0
            && (candidate.remaining == 0 || space <= profile.free_disk)
    });
    let corpus = pool.first()?.result.corpus;
    if pool.iter().any(|c| c.result.corpus != corpus) {
        return None;
    }
    if let Some(selected) = profile.selected {
        return pool
            .iter()
            .find(|c| c.installed && c.id == selected)
            .map(|c| c.id);
    }
    if profile.prefer_live && pool.iter().any(|c| c.result.live_passed) {
        pool.retain(|c| c.result.live_passed);
    }
    if pool.iter().any(|c| c.installed) {
        pool.retain(|c| c.installed);
    }
    let best = pool.iter().map(|c| c.result.error_ppm).min()?;
    pool.into_iter()
        .filter(|c| c.result.error_ppm <= best.saturating_add(20_000))
        .min_by_key(|c| (c.result.p95_ms, c.remaining, c.id))
        .map(|c| c.id)
}

pub(super) fn winner(
    request: &Value,
    root: &Path,
    ranked: &[&'static str],
    found: &HashMap<&'static str, FoundArtifact>,
) -> Option<&'static str> {
    let total = request.get("totalRam")?.as_u64()?;
    let tier_gib = [64, 32, 16, 8]
        .into_iter()
        .find(|tier| total >> 30 >= *tier)?;
    let profile = Profile {
        target: (std::env::consts::OS, std::env::consts::ARCH),
        tier_gib,
        language: request.get("language")?.as_str()?,
        free_ram: request.get("freeRam")?.as_u64()?.min(total),
        free_disk: request.get("freeDisk")?.as_u64()?,
        prefer_live: request
            .get("preferLive")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        selected: request.get("selected").and_then(Value::as_str),
    };
    let remaining = |artifact: &crate::catalog::Artifact| {
        if found.contains_key(artifact.id) {
            return 0;
        }
        let partial = crate::catalog::discovery::partial_path(root, artifact);
        let offset = partial
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && m.len() <= artifact.bytes)
            .map_or(0, |m| m.len());
        artifact.bytes - offset
    };
    let detector = remaining(super::find_artifact("speech-detector")?);
    let candidates = MEASUREMENTS
        .iter()
        .filter_map(|row| {
            let artifact = ARTIFACTS
                .iter()
                .find(|a| !a.is_detector() && row.matches(a) && ranked.contains(&a.id))?;
            Some(Candidate {
                id: artifact.id,
                installed: found.contains_key(artifact.id),
                remaining: detector + remaining(artifact),
                result: row,
            })
        })
        .collect();
    choose(&profile, candidates)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> Profile<'static> {
        Profile {
            target: ("macos", "aarch64"),
            tier_gib: 16,
            language: "en",
            free_ram: 1000,
            free_disk: RESERVE + 100,
            prefer_live: false,
            selected: None,
        }
    }
    fn row(error_ppm: u32, p95_ms: u32) -> Measurement {
        Measurement {
            digest: "test",
            engine: "transcribe-cpp-0.6.0",
            target: ("macos", "aarch64"),
            tier_gib: 16,
            language: "en",
            corpus: "en-wer-v1",
            samples_per_language: 30,
            failures: 0,
            error_ppm,
            p95_ms,
            peak_ram: 800,
            install_overhead: 0,
            live_passed: false,
        }
    }
    fn candidate<'a>(id: &'static str, result: &'a Measurement, remaining: u64) -> Candidate<'a> {
        Candidate {
            id,
            result,
            remaining,
            installed: remaining == 0,
        }
    }
    #[test]
    fn measurements_require_both_pinned_content_and_engine() {
        let artifact = super::super::find_artifact("whisper").unwrap();
        let mut result = row(60000, 100);
        assert!(!result.matches(artifact));
        result.digest = artifact.sha256;
        assert!(result.matches(artifact));
        result.engine = "unrelated-engine";
        assert!(!result.matches(artifact));
    }

    #[test]
    fn compares_only_within_two_absolute_points_then_latency_bytes_and_id() {
        let a = row(60000, 100);
        let b = row(80000, 50);
        let c = row(80001, 1);
        for reverse in [true, false] {
            let mut list = vec![
                candidate("a", &a, 10),
                candidate("b", &b, 30),
                candidate("c", &c, 1),
                candidate("z", &b, 20),
                candidate("y", &b, 20),
            ];
            if reverse {
                list.reverse();
            }
            assert_eq!(choose(&profile(), list), Some("y"));
        }
    }
    #[test]
    fn respects_resources_explicit_choice_and_live_fallback() {
        let a = row(60000, 100);
        let mut b = row(50000, 50);
        let mut p = profile();
        p.prefer_live = true;
        assert_eq!(
            choose(
                &p,
                vec![candidate("local", &a, 0), candidate("fast", &b, 10)]
            ),
            Some("local")
        );
        b.live_passed = true;
        assert_eq!(
            choose(
                &p,
                vec![candidate("local", &a, 0), candidate("fast", &b, 10)]
            ),
            Some("fast")
        );
        p.selected = Some("local");
        assert_eq!(
            choose(
                &p,
                vec![candidate("local", &a, 0), candidate("fast", &b, 10)]
            ),
            Some("local")
        );
        p.selected = None;
        assert_eq!(choose(&p, vec![candidate("large", &a, 101)]), None);
        p.free_disk = 0;
        assert_eq!(choose(&p, vec![candidate("local", &a, 0)]), Some("local"));
        p.free_ram = 999;
        assert_eq!(choose(&p, vec![candidate("local", &a, 0)]), None);
    }
    #[test]
    fn rejects_missing_failed_and_incomparable_evidence() {
        let a = row(60000, 100);
        let mut b = row(50000, 50);
        b.corpus = "different";
        assert_eq!(
            choose(
                &profile(),
                vec![candidate("a", &a, 0), candidate("b", &b, 0)]
            ),
            None
        );
        b.failures = 1;
        assert_eq!(choose(&profile(), vec![candidate("b", &b, 0)]), None);
        b.failures = 0;
        b.samples_per_language = 29;
        assert_eq!(choose(&profile(), vec![candidate("b", &b, 0)]), None);
        assert_eq!(choose(&profile(), vec![]), None);
    }
}
