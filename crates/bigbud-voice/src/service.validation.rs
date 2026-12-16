use super::CommandError;
use super::{FoundArtifact, discovery, write_event};
use crate::artifacts::ARTIFACTS;
use crate::catalog::Artifact;
use serde_json::Value;
use serde_json::json;
use std::fs;

pub(super) fn verify_download(
    path: &std::path::Path,
    artifact: &Artifact,
) -> Result<(), CommandError> {
    use crate::catalog::VerificationError;
    use crate::recognition::{Detector, RecognitionError, Recognizer, cache};
    let stamp = cache::identity(path).ok_or(CommandError::Storage)?;
    let result = if artifact.is_detector() {
        Detector::load(path).map(drop)
    } else {
        cache::release();
        Recognizer::load_expected(path, transcribe_cpp::Backend::Cpu, Some(artifact.id)).map(drop)
    };
    if cache::identity(path).as_ref() != Some(&stamp) {
        return Err(CommandError::Storage);
    }
    match result {
        Ok(()) => Ok(()),
        Err(RecognitionError::Verification(VerificationError::Read(_))) => {
            Err(CommandError::Storage)
        }
        Err(RecognitionError::Verification(_) | RecognitionError::Incompatible) => {
            let info = std::fs::symlink_metadata(path).map_err(|_| CommandError::Storage)?;
            if info.is_file() && info.len() >= artifact.bytes {
                std::fs::remove_file(path).map_err(|_| CommandError::Storage)?;
            }
            Err(CommandError::ModelUnavailable)
        }
        Err(_) => Err(CommandError::ModelUnavailable),
    }
}

pub(super) fn promote_verified(
    partial: &std::path::Path,
    target: &std::path::Path,
    artifact: &Artifact,
) -> Result<(), CommandError> {
    use crate::catalog::{VerificationError, verify};
    use std::fs;
    match fs::symlink_metadata(target) {
        Ok(info) if !info.is_file() => return Err(CommandError::Storage),
        Ok(_) => match verify(target) {
            Ok(existing) if existing.id == artifact.id => {
                return fs::remove_file(partial).map_err(|_| CommandError::Storage);
            }
            Err(VerificationError::Unsupported | VerificationError::Integrity) => (),
            _ => return Err(CommandError::Storage),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err(CommandError::Storage),
    }
    fs::rename(partial, target).map_err(|_| CommandError::Storage)
}

pub(super) fn apply_cleanup(value: &Value) -> Result<Value, CommandError> {
    let id = string_field(value, "id", 128)?;
    let text = string_field(value, "text", 8192)?;
    let ids = value
        .get("ids")
        .and_then(Value::as_array)
        .ok_or(CommandError::InvalidCommand)?;
    let final_text = crate::cleanup::candidates::apply(&text, ids).unwrap_or(text);
    Ok(serde_json::json!({"type":"cleaned","id":id,"text":final_text}))
}

pub(super) fn find_artifact(id: &str) -> Option<&'static Artifact> {
    ARTIFACTS.iter().find(|artifact| artifact.id == id)
}

pub(super) fn string_field(
    value: &Value,
    field: &str,
    max_len: usize,
) -> Result<String, CommandError> {
    let value = value
        .get(field)
        .and_then(Value::as_str)
        .ok_or(CommandError::InvalidCommand)?;
    if value.is_empty() || value.len() > max_len {
        return Err(CommandError::InvalidCommand);
    }
    Ok(value.to_owned())
}

pub(super) fn optional_string(
    value: &Value,
    field: &str,
    max_len: usize,
) -> Result<Option<String>, CommandError> {
    match value.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.len() <= max_len => {
            Ok((!value.is_empty()).then(|| value.clone()))
        }
        _ => Err(CommandError::InvalidCommand),
    }
}

impl super::Service {
    pub(super) fn verify_model(&mut self, value: &Value) -> Result<(), CommandError> {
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
        verify_download(&partial, artifact)?;
        let target = discovery::model_path(&root, artifact);
        promote_verified(&partial, &target, artifact)?;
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

    pub(super) fn remove_model(&mut self, value: &Value) -> Result<(), CommandError> {
        self.reap_finished();
        let root = self.root()?.to_path_buf();
        let id = string_field(value, "model", 128)?;
        let artifact = find_artifact(&id).ok_or(CommandError::UnknownModel)?;
        if self
            .state
            .active
            .as_ref()
            .is_some_and(|active| active.model == id || artifact.is_detector())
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
                fs::remove_file(&path).map_err(|_| CommandError::Storage)?;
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
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn promotion_repairs_corrupt_files_but_refuses_links() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("voice-{}-repair", std::process::id()));
        fs::create_dir(&root).unwrap();
        let partial = root.join("model.partial");
        let target = root.join("model.gguf");
        let detector = find_artifact("speech-detector").unwrap();
        fs::write(&partial, b"replacement").unwrap();
        #[cfg(unix)]
        {
            let external = root.join("external");
            fs::write(&external, b"original").unwrap();
            std::os::unix::fs::symlink(&external, &target).unwrap();
            assert!(promote_verified(&partial, &target, detector).is_err());
            assert_eq!(fs::read(&external).unwrap(), b"original");
            fs::remove_file(&target).unwrap();
            fs::remove_file(external).unwrap();
        }
        fs::write(&target, b"bad").unwrap();
        promote_verified(&partial, &target, detector).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"replacement");
        fs::remove_file(target).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn retry_discards_only_completed_bad_downloads() {
        let detector = find_artifact("speech-detector").unwrap();
        let path = std::env::temp_dir().join(format!("voice-{}-retry.partial", std::process::id()));
        let file = std::fs::File::create_new(&path).unwrap();
        file.set_len(11).unwrap();
        assert!(verify_download(&path, detector).is_err());
        assert!(path.exists());
        file.set_len(detector.bytes).unwrap();
        drop(file);
        assert!(verify_download(&path, detector).is_err());
        assert!(!path.exists());
    }
}
