use super::{Detector, RecognitionError, SAMPLE_RATE};
use transcribe_cpp::{CancelToken, Error, RunOptions, Session, VadOptions};

pub(super) const TOK234_LEADING_SAMPLES: usize = 2_560;
pub(super) const TOK234_TRAILING_SAMPLES: usize = 24_000;
const MAX_SEGMENT: usize = 20 * SAMPLE_RATE;

pub(super) fn run(
    session: &mut Session,
    pcm: &[f32],
    options: &RunOptions,
    cancel: &CancelToken,
    variant: &str,
    detector: &mut Detector,
) -> Result<String, RecognitionError> {
    run_with(
        pcm,
        cancel,
        variant,
        |audio, cancel, options| {
            detector.0.set_cancel_token(cancel);
            let speech = detector.0.run(audio, options);
            detector.0.clear_cancel_token();
            speech.map(|speech| speech.segments)
        },
        |chunk| Ok(session.run(chunk, options)?.text),
    )
}

fn run_with(
    pcm: &[f32],
    cancel: &CancelToken,
    variant: &str,
    select_segments: impl FnOnce(
        &[f32],
        &CancelToken,
        &VadOptions,
    ) -> Result<Vec<transcribe_cpp::VadSegment>, Error>,
    mut decode: impl FnMut(&[f32]) -> Result<String, Error>,
) -> Result<String, RecognitionError> {
    match variant {
        "tok234-mini" => Ok(decode(&pad_mini(pcm))?),
        "tok234" => {
            // Leave room for Silero's boundary padding within the model's 20 s limit.
            let vad = VadOptions {
                min_silence_ms: 550,
                speech_pad_ms: 180,
                max_speech_ms: 19_500,
                ..Default::default()
            };
            let segments = select_segments(pcm, cancel, &vad)?;
            decode_segments(pcm, &segments, cancel, decode)
        }
        _ => Ok(decode(pcm)?),
    }
}

fn pad_mini(pcm: &[f32]) -> Vec<f32> {
    let mut padded =
        Vec::with_capacity(TOK234_LEADING_SAMPLES + pcm.len() + TOK234_TRAILING_SAMPLES);
    padded.resize(TOK234_LEADING_SAMPLES, 0.0);
    padded.extend_from_slice(pcm);
    padded.resize(padded.len() + TOK234_TRAILING_SAMPLES, 0.0);
    padded
}

fn decode_segments(
    pcm: &[f32],
    segments: &[transcribe_cpp::VadSegment],
    cancel: &CancelToken,
    mut decode: impl FnMut(&[f32]) -> Result<String, Error>,
) -> Result<String, RecognitionError> {
    let mut result = String::new();
    for segment in segments {
        let start =
            usize::try_from(segment.start_sample).map_err(|_| RecognitionError::InvalidAudio)?;
        let end =
            usize::try_from(segment.end_sample).map_err(|_| RecognitionError::InvalidAudio)?;
        let samples = pcm.get(start..end).ok_or(RecognitionError::InvalidAudio)?;
        for chunk in samples.chunks(MAX_SEGMENT) {
            if cancel.is_cancelled() {
                return Err(Error::Aborted {
                    message: "dictation cancelled".into(),
                    partial: None,
                }
                .into());
            }
            let text = decode(chunk)?;
            let text = text.trim();
            if !text.is_empty() {
                if !result.is_empty() {
                    result.push(' ');
                }
                result.push_str(text);
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mini_padding_preserves_audio_between_silence_prefix_and_suffix() {
        let input = [0.25, -0.5, 0.75];
        let padded = pad_mini(&input);
        assert_eq!(padded.len(), 2560 + input.len() + 24000);
        assert!(padded[..2560].iter().all(|sample| *sample == 0.0));
        assert_eq!(&padded[2560..2560 + input.len()], &input);
        assert!(
            padded[2560 + input.len()..]
                .iter()
                .all(|sample| *sample == 0.0)
        );
    }

    #[test]
    fn mini_route_decodes_the_padded_audio_without_running_vad() {
        let pcm = [0.25, -0.5];
        let mut decoded = Vec::new();
        let text = run_with(
            &pcm,
            &CancelToken::new(),
            "tok234-mini",
            |_, _, _| panic!("mini route must not select VAD segments"),
            |audio| {
                decoded.push(audio.to_vec());
                Ok("mini".into())
            },
        )
        .unwrap();
        assert_eq!(text, "mini");
        assert_eq!(decoded.len(), 1);
        assert_eq!(
            decoded[0].len(),
            TOK234_LEADING_SAMPLES + pcm.len() + TOK234_TRAILING_SAMPLES
        );
        assert_eq!(
            &decoded[0][TOK234_LEADING_SAMPLES..TOK234_LEADING_SAMPLES + pcm.len()],
            &pcm
        );
    }

    #[test]
    fn tok234_route_uses_configured_vad_and_decodes_only_selected_segments() {
        let pcm = [0.1, 0.2, 0.3, 0.4];
        let mut decoded = Vec::new();
        let text = run_with(
            &pcm,
            &CancelToken::new(),
            "tok234",
            |audio, _, vad| {
                assert_eq!(audio, pcm);
                assert_eq!(vad.min_silence_ms, 550);
                assert_eq!(vad.speech_pad_ms, 180);
                assert_eq!(vad.max_speech_ms, 19_500);
                Ok(vec![segment(1, 3)])
            },
            |audio| {
                decoded.push(audio.to_vec());
                Ok(" speech ".into())
            },
        )
        .unwrap();
        assert_eq!(decoded, [vec![0.2, 0.3]]);
        assert_eq!(text, "speech");
    }

    #[test]
    fn tok234_vad_errors_propagate_without_decoding() {
        let mut decoded = false;
        let result = run_with(
            &[0.1],
            &CancelToken::new(),
            "tok234",
            |_, _, _| {
                Err(Error::Aborted {
                    message: "VAD failed".into(),
                    partial: None,
                })
            },
            |_| {
                decoded = true;
                Ok("unexpected".into())
            },
        );
        assert!(matches!(
            result,
            Err(RecognitionError::Engine(Error::Aborted { .. }))
        ));
        assert!(!decoded);
    }

    #[test]
    fn tok234_cancellation_during_vad_prevents_segment_decoding() {
        let cancel = CancelToken::new();
        let result = run_with(
            &[0.1],
            &cancel,
            "tok234",
            |_, token, _| {
                token.cancel();
                Ok(vec![segment(0, 1)])
            },
            |_| Ok("unexpected".into()),
        );
        assert!(matches!(
            result,
            Err(RecognitionError::Engine(Error::Aborted { .. }))
        ));
    }

    #[test]
    fn legacy_route_decodes_original_audio_without_running_vad() {
        let pcm = [0.2, 0.4];
        let mut decoded = Vec::new();
        let text = run_with(
            &pcm,
            &CancelToken::new(),
            "legacy",
            |_, _, _| panic!("legacy route must not select VAD segments"),
            |audio| {
                decoded.push(audio.to_vec());
                Ok("legacy".into())
            },
        )
        .unwrap();
        assert_eq!(decoded, [pcm]);
        assert_eq!(text, "legacy");
    }

    fn segment(start: i64, end: i64) -> transcribe_cpp::VadSegment {
        let mut segment = transcribe_cpp::VadSegment::default();
        segment.start_sample = start;
        segment.end_sample = end;
        segment
    }

    #[test]
    fn honors_pauses_and_caps_uninterrupted_speech_without_losing_the_tail() {
        let pcm = vec![0.; MAX_SEGMENT + 9];
        let ranges = [segment(0, 2), segment(5, pcm.len() as i64)];
        let mut lengths = Vec::new();
        let text = decode_segments(&pcm, &ranges, &CancelToken::new(), |samples| {
            lengths.push(samples.len());
            Ok(match samples.len() {
                2 => " first ",
                4 => "last",
                _ => " ",
            }
            .into())
        })
        .unwrap();
        assert_eq!(lengths, [2, 320_000, 4]);
        assert_eq!(text, "first last");
    }

    #[test]
    fn cancellation_between_utterances_discards_partial_output() {
        let cancel = CancelToken::new();
        let mut calls = 0;
        let result = decode_segments(&[0.; 3], &[segment(0, 1), segment(2, 3)], &cancel, |_| {
            calls += 1;
            cancel.cancel();
            Ok("partial".into())
        });
        assert_eq!(calls, 1);
        assert!(matches!(
            result,
            Err(RecognitionError::Engine(Error::Aborted { .. }))
        ));
    }
}
