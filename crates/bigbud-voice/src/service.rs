#[path = "service.benchmarks.rs"]
mod benchmarks;
#[path = "service.engine.rs"]
mod engine;
#[path = "service.hold.rs"]
mod hold;
#[path = "service.lease.rs"]
mod lease;
#[path = "service.packages.rs"]
mod packs;
#[path = "service.recommendation.rs"]
mod recommendation;
#[path = "service.session.rs"]
mod session;
#[path = "service.stdio.rs"]
mod stdio;
#[path = "service.validation.rs"]
mod validation;

use crate::catalog::valid_language;
use recommendation::ranked_models;
use validation::{find_artifact, optional_string, string_field};

use crate::artifacts::ARTIFACTS;
use crate::catalog::Artifact;
use crate::catalog::discovery::{self, FoundArtifact};
#[path = "service.output.rs"]
mod output;
use output::{Output, write_event};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::thread::JoinHandle;
use transcribe_cpp::CancelToken;

struct ActiveSession {
    id: String,
    model: String,
    sender: std::sync::mpsc::Sender<session::Control>,
    cancel: CancelToken,
    join: JoinHandle<()>,
    hold_id: Option<String>,
    lease: Option<lease::HoldLease>,
}

struct State {
    packs: packs::Catalog,
    root: Option<PathBuf>,
    found: std::collections::HashMap<&'static str, FoundArtifact>,
    active: Option<ActiveSession>,
}

struct Service {
    output: Output,
    state: State,
}

pub fn run_stdio() -> Result<(), Box<dyn std::error::Error>> {
    stdio::run()
}

#[derive(Debug, thiserror::Error)]
enum CommandError {
    #[error("voice helper requires hello before operations")]
    NotInitialized,
    #[error("invalid command")]
    InvalidCommand,
    #[error("voice helper is busy with another session")]
    Busy,
    #[error("voice model is not installed and verified")]
    ModelUnavailable,
    #[error("model identifier is not in the built-in catalog")]
    UnknownModel,
    #[error("model is in use by the active session")]
    ModelInUse,
    #[error("external models are read-only")]
    ExternalModel,
    #[error("voice storage operation failed")]
    Storage,
    #[error("Not enough memory available for this speech model.")]
    LowMemory,
}

impl Service {
    fn new(output: Output) -> Self {
        Self {
            output,
            state: State {
                packs: packs::Catalog::default(),
                root: None,
                found: std::collections::HashMap::new(),
                active: None,
            },
        }
    }

    pub fn handle(&mut self, value: Value) {
        let start_id = value
            .get("type")
            .and_then(Value::as_str)
            .filter(|kind| *kind == "start")
            .and_then(|_| value.get("id").and_then(Value::as_str))
            .map(str::to_owned);
        let result = self.handle_command(value);
        if let Err(error) = result {
            let event = match start_id {
                Some(id) => json!({"type":"error","id":id,"message":error.to_string()}),
                None => json!({"type":"error","message":error.to_string()}),
            };
            write_event(&self.output, event);
        }
    }

    fn handle_command(&mut self, value: Value) -> Result<(), CommandError> {
        let kind = value
            .get("type")
            .and_then(Value::as_str)
            .ok_or(CommandError::InvalidCommand)?;
        match kind {
            "hello" if self.state.root.is_none() => self.hello(&value),
            _ if self.state.root.is_none() => Err(CommandError::NotInitialized),
            "apply-cleanup" => {
                write_event(&self.output, validation::apply_cleanup(&value)?);
                Ok(())
            }
            "scan" => self.scan(&value),
            "unload" => {
                crate::recognition::cache::release();
                Ok(())
            }
            "devices" => self.devices(),
            "start" => self.start(&value),
            "hold-renew" => hold::renew(self, &value),
            "stop" => hold::control(self, &value, false),
            "cancel" => hold::control(self, &value, true),
            "verify-package" => self.package_command(&value, true),
            "remove-package" => self.package_command(&value, false),
            "verify" => self.verify_model(&value),
            "remove" => self.remove_model(&value),
            _ => Err(CommandError::InvalidCommand),
        }
    }

    fn hello(&mut self, value: &Value) -> Result<(), CommandError> {
        if value.get("version").and_then(Value::as_u64) != Some(1) {
            return Err(CommandError::InvalidCommand);
        }
        let root = value
            .get("root")
            .and_then(Value::as_str)
            .ok_or(CommandError::InvalidCommand)?;
        let root_path = PathBuf::from(root);
        if !root_path.is_absolute() {
            return Err(CommandError::InvalidCommand);
        }
        fs::create_dir_all(&root_path).map_err(|_| CommandError::Storage)?;
        let root = fs::canonicalize(&root_path).map_err(|_| CommandError::Storage)?;
        if !fs::metadata(&root)
            .map_err(|_| CommandError::Storage)?
            .is_dir()
        {
            return Err(CommandError::Storage);
        }
        self.state.packs = packs::Catalog::negotiate(value)?;
        self.state.root = Some(root);
        write_event(&self.output, self.state.packs.ready());
        Ok(())
    }

    fn scan(&mut self, value: &Value) -> Result<(), CommandError> {
        let root = self.root()?;
        let language = string_field(value, "language", 32)?;
        if !valid_language(&language) {
            return Err(CommandError::InvalidCommand);
        }
        let roots = value
            .get("roots")
            .and_then(Value::as_array)
            .ok_or(CommandError::InvalidCommand)?;
        if roots.len() > 64 {
            return Err(CommandError::InvalidCommand);
        }
        let approved = roots
            .iter()
            .map(|root| {
                root.as_str()
                    .map(str::to_owned)
                    .ok_or(CommandError::InvalidCommand)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let package_only = value.get("packageOnly").and_then(Value::as_bool) == Some(true);
        self.state.found = discovery::scan_for(root, &approved, package_only)
            .map_err(|_| CommandError::Storage)?;
        if let Some(ignored) = value.get("forgotten").and_then(Value::as_array) {
            self.state.found.retain(|id, item| {
                !item.external
                    || !ignored
                        .iter()
                        .take(ARTIFACTS.len())
                        .any(|v| v.as_str() == Some(*id))
            });
        }
        let mut models = ARTIFACTS
            .iter()
            .filter(|artifact| !package_only || artifact.is_detector())
            .map(|artifact| discovery::metadata(artifact, self.state.found.get(artifact.id)))
            .collect::<Vec<_>>();
        let mut ranked = if package_only {
            Vec::new()
        } else {
            ranked_models(&language, &self.state.found)
        };
        let root = self.root()?.to_owned();
        self.state
            .packs
            .scan(&root, &approved, value, &language, &mut models, &mut ranked);
        let measured = benchmarks::winner(value, &root, &ranked, &self.state.found);
        write_event(
            &self.output,
            json!({"type":"catalog","models":models,"language":language,"ranked":ranked,"measured":measured,"recommended":ranked.first()}),
        );
        Ok(())
    }

    fn devices(&self) -> Result<(), CommandError> {
        let devices = crate::audio::input_devices().map_err(|_| CommandError::Storage)?;
        write_event(&self.output, json!({"type":"devices","devices":devices}));
        Ok(())
    }

    fn start(&mut self, value: &Value) -> Result<(), CommandError> {
        self.reap_finished();
        if self.state.active.is_some() {
            return Err(CommandError::Busy);
        }
        let root = self.root()?.to_path_buf();
        let id = string_field(value, "id", 128)?;
        if id.trim().is_empty() || id.chars().any(char::is_control) {
            return Err(CommandError::InvalidCommand);
        }
        let model_id = string_field(value, "model", 128)?;
        if let Some(package) = crate::packages::find(&model_id) {
            packs::check_memory(value, package)?;
        }
        let model_path = engine::Source::resolve(self, &root, &model_id)?;
        let detector = find_artifact("speech-detector").ok_or(CommandError::UnknownModel)?;
        let detector_path = self.artifact_path(&root, detector)?;
        let language = string_field(value, "language", 32)?;
        if !valid_language(&language) {
            return Err(CommandError::InvalidCommand);
        }
        if model_id != "apple-speech"
            && !self.state.packs.supports(&model_id, &language)
            && !ranked_models(&language, &self.state.found).contains(&model_id.as_str())
        {
            return Err(CommandError::ModelUnavailable);
        }
        let device = optional_string(value, "device", 512)?;
        let hold_id = optional_string(value, "holdId", 128)?;
        if hold_id
            .as_ref()
            .is_some_and(|hold| hold.trim().is_empty() || hold.chars().any(char::is_control))
        {
            return Err(CommandError::InvalidCommand);
        }
        let cleanup = !self.state.packs.supports(&model_id, &language)
            && value
                .get("cleanup")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        let live = value.get("live").and_then(Value::as_bool).unwrap_or(false);
        let cancel = CancelToken::new();
        let lease = hold_id
            .as_ref()
            .map(|hold_id| lease::HoldLease::new(id.clone(), hold_id.clone(), cancel.clone()));
        let request = session::Request {
            id: id.clone(),
            model: model_path,
            detector_path,
            language,
            device,
            cleanup,
            want_live: live,
            hold_lease: lease.clone(),
        };
        let (sender, cancel, join) = session::spawn(self.output.clone(), request, cancel);
        self.state.active = Some(ActiveSession {
            id,
            model: model_id,
            sender,
            cancel,
            join,
            hold_id,
            lease,
        });
        Ok(())
    }

    pub fn shutdown(&mut self) {
        if let Some(active) = self.state.active.take() {
            active.cancel.cancel();
            let _sent = active.sender.send(session::Control::Cancel);
            let _joined = active.join.join();
        }
    }

    fn artifact_path(
        &self,
        root: &Path,
        artifact: &'static Artifact,
    ) -> Result<PathBuf, CommandError> {
        let path = self
            .state
            .found
            .get(artifact.id)
            .map(|found| found.path.clone())
            .unwrap_or_else(|| discovery::model_path(root, artifact));
        let metadata = fs::symlink_metadata(&path).map_err(|_| CommandError::ModelUnavailable)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(CommandError::ModelUnavailable);
        }
        // Hash and check the requested identity once on the inference thread, not on the control loop.
        Ok(path)
    }

    fn root(&self) -> Result<&Path, CommandError> {
        self.state
            .root
            .as_deref()
            .ok_or(CommandError::NotInitialized)
    }

    fn reap_finished(&mut self) {
        if self
            .state
            .active
            .as_ref()
            .is_some_and(|active| active.join.is_finished() || active.cancel.is_cancelled())
            && let Some(active) = self.state.active.take()
        {
            let _joined = active.join.join();
        }
    }
}
