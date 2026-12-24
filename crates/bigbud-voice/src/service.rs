#[path = "service.benchmarks.rs"]
mod benchmarks;
#[path = "service.engine.rs"]
mod engine;
#[path = "service.hold.rs"]
mod hold;
#[path = "service.lease.rs"]
mod lease;
#[path = "service.preload.rs"]
mod preload;
#[path = "service.recommendation.rs"]
mod recommendation;
#[path = "service.session.rs"]
mod session;
#[path = "service.stdio.rs"]
mod stdio;
#[path = "service.validation.rs"]
mod validation;

use recommendation::ranked_models;
use validation::{find_artifact, optional_string, string_field, valid_language};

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
    root: Option<PathBuf>,
    found: std::collections::HashMap<&'static str, FoundArtifact>,
    verified: discovery::VerificationCache,
    active: Option<ActiveSession>,
}

struct Service {
    preloader: Option<preload::Preloader>,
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
    #[error("could not remove the model; another bigbud build may be using it")]
    RemoveBlocked,
}

impl Service {
    fn new(output: Output) -> Self {
        Self {
            preloader: None,
            output,
            state: State {
                root: None,
                found: std::collections::HashMap::new(),
                verified: discovery::VerificationCache::default(),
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
            "preload" => {
                self.preload(&value);
                Ok(())
            }
            "unload" => {
                crate::recognition::cache::release();
                Ok(())
            }
            "devices" => self.devices(),
            "start" => self.start(&value),
            "hold-renew" => hold::renew(self, &value),
            "stop" => hold::control(self, &value, false),
            "cancel" => hold::control(self, &value, true),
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
        self.state.root = Some(root);
        write_event(
            &self.output,
            json!({"type":"ready","version":1,"maxBytes":crate::protocol::MAX_FRAME_BYTES,"capabilities":["scan","verify","dictation","cleanup","hold-lease","preload"]}),
        );
        Ok(())
    }

    fn scan(&mut self, value: &Value) -> Result<(), CommandError> {
        // Owned so the verification cache can be borrowed mutably below.
        let root = self.root()?.to_path_buf();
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
        self.state.found = discovery::scan(&root, &approved, &mut self.state.verified)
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
        let models = ARTIFACTS
            .iter()
            .map(|artifact| discovery::metadata(artifact, self.state.found.get(artifact.id)))
            .collect::<Vec<_>>();
        let ranked = ranked_models(&language, &self.state.found);
        let measured = benchmarks::winner(value, self.root()?, &ranked, &self.state.found);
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
        let model_path = engine::Source::resolve(self, &root, &model_id)?;
        let detector = find_artifact("speech-detector").ok_or(CommandError::UnknownModel)?;
        let detector_path = self.artifact_path(&root, detector)?;
        let language = string_field(value, "language", 32)?;
        if !valid_language(&language) {
            return Err(CommandError::InvalidCommand);
        }
        if model_id != "apple-speech"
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
        let cleanup = value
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

    fn verify_model(&mut self, value: &Value) -> Result<(), CommandError> {
        self.reap_finished();
        if self.state.active.is_some() {
            return Err(CommandError::Busy);
        }
        let root = self.root()?.to_path_buf();
        let id = string_field(value, "model", 128)?;
        let artifact = find_artifact(&id).ok_or(CommandError::UnknownModel)?;
        let partial = discovery::partial_path(&root, artifact);
        let metadata =
            fs::symlink_metadata(&partial).map_err(|_| CommandError::ModelUnavailable)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(CommandError::ModelUnavailable);
        }
        validation::verify_download(&partial, artifact)?;
        let target = discovery::model_path(&root, artifact);
        validation::promote_verified(&partial, &target, artifact)?;
        self.state.found.insert(
            artifact.id,
            FoundArtifact {
                artifact,
                path: target,
                external: false,
            },
        );
        write_event(&self.output, json!({"type":"verified","model":id}));
        Ok(())
    }

    fn remove_model(&mut self, value: &Value) -> Result<(), CommandError> {
        self.reap_finished();
        let root = self.root()?.to_path_buf();
        let id = string_field(value, "model", 128)?;
        let artifact = find_artifact(&id).ok_or(CommandError::UnknownModel)?;
        if self
            .state
            .active
            .as_ref()
            .is_some_and(|active| active.model == id || id == "speech-detector")
        {
            return Err(CommandError::ModelInUse);
        }
        if self
            .state
            .found
            .get(artifact.id)
            .is_some_and(|found| found.external)
        {
            return Err(CommandError::ExternalModel);
        }
        let path = discovery::model_path(&root, artifact);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                fs::remove_file(&path).map_err(|_| CommandError::RemoveBlocked)?;
            }
            Ok(_) => return Err(CommandError::Storage),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(CommandError::Storage),
        }
        let partial = discovery::partial_path(&root, artifact);
        match fs::symlink_metadata(&partial) {
            Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                fs::remove_file(&partial).map_err(|_| CommandError::Storage)?;
            }
            Ok(_) => return Err(CommandError::Storage),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(CommandError::Storage),
        }
        self.state.found.remove(artifact.id);
        write_event(&self.output, json!({"type":"removed","model":id}));
        Ok(())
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
