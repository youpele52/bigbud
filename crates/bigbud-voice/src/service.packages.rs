use super::{CommandError, Service, string_field, write_event};
use crate::packages::{PACKAGES, Package};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[cfg(feature = "onnx")]
fn runtime_available() -> bool {
    sherpa_onnx::version() == "2.0.4"
}
#[cfg(not(feature = "onnx"))]
fn runtime_available() -> bool {
    false
}

#[derive(Default)]
pub(super) struct Catalog {
    enabled: Vec<&'static Package>,
    found: HashMap<&'static str, (PathBuf, bool)>,
}

impl Catalog {
    pub(super) fn negotiate(hello: &Value) -> Result<Self, CommandError> {
        Self::negotiate_registry(hello, PACKAGES)
    }

    fn negotiate_registry(
        hello: &Value,
        registry: &'static [Package],
    ) -> Result<Self, CommandError> {
        let Some(pins) = hello.get("packageDigests") else {
            return Ok(Self::default());
        };
        if !crate::packages::validate(registry) {
            return Err(CommandError::InvalidCommand);
        }
        let pins = pins
            .as_array()
            .filter(|v| v.len() <= 32)
            .ok_or(CommandError::InvalidCommand)?;
        let enabled: Vec<_> = registry
            .iter()
            .filter(|p| {
                let digest = p.digest();
                pins.iter().any(|v| v.as_str() == Some(digest.as_str()))
            })
            .collect();
        if enabled.len() != pins.len() {
            return Err(CommandError::UnknownModel);
        }
        Ok(Self {
            enabled,
            found: HashMap::new(),
        })
    }

    pub(super) fn ready(&self) -> Value {
        let mut caps = vec![
            "scan",
            "verify",
            "dictation",
            "cleanup",
            "hold-lease",
            "packages-v1",
        ];
        if runtime_available() {
            caps.push("sherpa-onnx-2.0.4");
        }
        json!({"type":"ready","version":1,"maxBytes":crate::protocol::MAX_FRAME_BYTES,"capabilities":caps,"packageDigests":self.enabled.iter().map(|p|p.digest()).collect::<Vec<_>>()})
    }

    pub(super) fn scan(
        &mut self,
        root: &Path,
        roots: &[String],
        request: &Value,
        language: &str,
        models: &mut Vec<Value>,
        ranked: &mut Vec<&'static str>,
    ) {
        self.found.clear();
        let mut region = Vec::new();
        for &package in &self.enabled {
            let ignored = request
                .get("forgotten")
                .and_then(Value::as_array)
                .is_some_and(|ids| ids.iter().take(128).any(|x| x.as_str() == Some(package.id)));
            let found = package.discover(root, if ignored { &[] } else { roots });
            let mut item = package.metadata(
                found.is_some(),
                found.as_ref().is_some_and(|(_, external)| *external),
            );
            if let Some(paths) = found {
                self.found.insert(package.id, paths);
            }
            let regional = package.regional(language);
            if let Some(fields) = item.as_object_mut() {
                fields.insert("regional".into(), json!(regional));
            }
            models.push(item);
            if package.supports(language) {
                if regional {
                    region.push(package.id);
                } else {
                    ranked.push(package.id);
                }
            }
        }
        region.append(ranked);
        *ranked = region;
    }

    #[cfg(feature = "onnx")]
    pub(super) fn source(&self, id: &str) -> Option<(&'static Package, PathBuf)> {
        let package = self.enabled.iter().copied().find(|p| p.id == id)?;
        let (dir, _) = self.found.get(id)?;
        Some((package, dir.clone()))
    }
    pub(super) fn supports(&self, id: &str, lang: &str) -> bool {
        cfg!(feature = "onnx") && self.enabled.iter().any(|p| p.id == id && p.supports(lang))
    }
}

pub(super) fn check_memory(request: &Value, package: &Package) -> Result<(), CommandError> {
    if request
        .get("freeRam")
        .and_then(Value::as_u64)
        .is_some_and(|free| free >= package.profile.min_free_ram())
    {
        Ok(())
    } else {
        Err(CommandError::LowMemory)
    }
}

impl Service {
    pub(super) fn package_command(
        &mut self,
        value: &Value,
        install: bool,
    ) -> Result<(), CommandError> {
        self.reap_finished();
        if self.state.active.is_some() {
            return Err(CommandError::Busy);
        }
        let id = string_field(value, "model", 128)?;
        let job = string_field(value, "job", 64)?;
        let digest = string_field(value, "digest", 64)?;
        let pack = self
            .state
            .packs
            .enabled
            .iter()
            .copied()
            .find(|p| p.id == id && p.digest() == digest)
            .ok_or(CommandError::UnknownModel)?;
        if self
            .state
            .packs
            .found
            .get(pack.id)
            .is_some_and(|(_, external)| *external)
        {
            return Err(CommandError::ExternalModel);
        }
        let root = self.root()?;
        if install {
            check_memory(value, pack)?;
            #[cfg(not(feature = "onnx"))]
            return Err(CommandError::ModelUnavailable);
            #[cfg(feature = "onnx")]
            pack.install(root, |dir| {
                crate::onnx::Decoder::load(pack, dir)
                    .map(drop)
                    .map_err(|_| std::io::Error::other("Model probe failed"))
            })
            .map_err(|_| CommandError::ModelUnavailable)?;
        } else {
            pack.remove(root).map_err(|_| CommandError::Storage)?;
            self.state.packs.found.remove(pack.id);
        }
        write_event(
            &self.output,
            json!({"type":if install {"package-verified"}else{"removed"},"model":id,"digest":digest,"job":job}),
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn memory_budget_is_required_before_probing_or_loading() {
        for package in PACKAGES {
            let min = package.profile.min_free_ram();
            assert!(check_memory(&json!({}), package).is_err());
            assert!(check_memory(&json!({"freeRam":min-1}), package).is_err());
            assert!(check_memory(&json!({"freeRam":min}), package).is_ok());
        }
    }

    #[test]
    fn package_negotiation_requires_exact_pins_and_preserves_legacy_scan() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../protocol/voice/packages.fixture.json"
        ))
        .unwrap();
        let mut catalog = Catalog::negotiate(&fixture).unwrap();
        let ready = catalog.ready();
        assert_eq!(ready["packageDigests"], fixture["packageDigests"]);
        for capability in fixture["capabilities"].as_array().unwrap() {
            assert!(
                ready["capabilities"]
                    .as_array()
                    .unwrap()
                    .contains(capability)
            );
        }
        assert_eq!(runtime_available(), cfg!(feature = "onnx"));
        assert!(Catalog::negotiate(&json!({"packageDigests":["absent"]})).is_err());
        let mut legacy = Catalog::negotiate(&json!({})).unwrap();
        let root = std::env::temp_dir().join(format!("pack-scan-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let mut models = Vec::new();
        let mut ranked = vec!["default"];
        legacy.scan(&root, &[], &json!({}), "en-NG", &mut models, &mut ranked);
        assert!(models.is_empty());
        catalog.scan(&root, &[], &json!({}), "en-NG", &mut models, &mut ranked);
        assert_eq!(models.len(), 2);
        for (index, row) in models.iter().enumerate() {
            assert_eq!(row["id"], fixture["models"][index]);
            assert_eq!(row["regional"], true);
            assert_eq!(row["installed"], false);
            assert_eq!(row["files"].as_array().unwrap().len(), 4);
        }
        assert_eq!(ranked.last(), Some(&"default"));
        let mut general = vec!["default"];
        catalog.scan(&root, &[], &json!({}), "en", &mut Vec::new(), &mut general);
        assert_eq!(general.first(), Some(&"default"));
        std::fs::remove_dir(root).unwrap();
    }
}

#[cfg(test)]
#[path = "service.packages.conformance.rs"]
mod conformance;
