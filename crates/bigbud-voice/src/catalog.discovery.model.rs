use crate::artifacts::ARTIFACTS;
use crate::catalog::{Artifact, HintProfile};

pub(crate) fn find_artifact<'a>(artifacts: &'a [Artifact], id: &str) -> Option<&'a Artifact> {
    artifacts.iter().find(|artifact| artifact.id == id)
}

pub(crate) fn language_hint(id: &str, language: &str) -> Option<String> {
    language_hint_in(ARTIFACTS, id, language)
}

pub(crate) fn language_hint_in(artifacts: &[Artifact], id: &str, language: &str) -> Option<String> {
    let artifact = find_artifact(artifacts, id)?;
    language_hint_for(artifact, language)
}

fn language_hint_for(artifact: &Artifact, language: &str) -> Option<String> {
    if language.eq_ignore_ascii_case("auto") {
        return None;
    }
    let normalized = language.split_once('-').map_or_else(
        || language.to_ascii_lowercase(),
        |(base, _)| base.to_ascii_lowercase(),
    );
    let hint = match artifact.metadata.hint {
        HintProfile::None => return None,
        HintProfile::Base => normalized.as_str(),
        HintProfile::Qwen if normalized == "zh" => return None,
        HintProfile::Qwen => normalized.as_str(),
        HintProfile::Whisper => match normalized.as_str() {
            "fil" => "tl",
            "nb" => "no",
            _ => normalized.as_str(),
        },
        HintProfile::Nemotron => match normalized.as_str() {
            "en" => "en-US",
            "es" => "es-ES",
            "fr" => "fr-FR",
            "de" => "de-DE",
            "it" => "it-IT",
            "pt" => "pt-BR",
            "nl" => "nl-NL",
            "tr" => "tr-TR",
            "ru" => "ru-RU",
            "uk" => "uk-UA",
            "pl" => "pl-PL",
            "cs" => "cs-CZ",
            "sk" => "sk-SK",
            "bg" => "bg-BG",
            "hr" => "hr-HR",
            "ro" => "ro-RO",
            "hu" => "hu-HU",
            "sv" => "sv-SE",
            "da" => "da-DK",
            "fi" => "fi-FI",
            "et" => "et-EE",
            "ar" => "ar-AR",
            "hi" => "hi-IN",
            "ja" => "ja-JP",
            "ko" => "ko-KR",
            "zh" => "zh-CN",
            "vi" => "vi-VN",
            _ => return None,
        },
    };
    Some(hint.to_owned())
}

pub fn model_description(id: &str) -> (&'static str, &'static [&'static str], bool, &'static str) {
    model_description_in(ARTIFACTS, id)
}

pub(crate) fn model_description_in(
    artifacts: &[Artifact],
    id: &str,
) -> (&'static str, &'static [&'static str], bool, &'static str) {
    find_artifact(artifacts, id).map_or(
        ("Unknown voice artifact", &[], false, "Unknown"),
        |artifact| {
            let metadata = artifact.metadata;
            (
                metadata.name,
                metadata.languages,
                metadata.live,
                metadata.license,
            )
        },
    )
}
