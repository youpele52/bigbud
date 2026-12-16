use crate::recognition::SAMPLE_RATE;

pub(crate) fn normalize(raw: &str) -> String {
    let mut text = raw.trim();
    let token = text.strip_prefix('<').unwrap_or(text);
    if let Some((tag, rest)) = token.strip_prefix('|').and_then(|v| v.split_once("|>"))
        && (2..=3).contains(&tag.len())
        && tag.bytes().all(|c| c.is_ascii_lowercase())
    {
        text = rest.trim_start();
    }
    text.replace('ب', "6").replace('к', "8")
}

const BLOCK: usize = SAMPLE_RATE / 50;
const PAUSE: usize = 35;
const LIMIT: usize = 12 * SAMPLE_RATE;
const UPDATE: usize = 4 * SAMPLE_RATE;

#[derive(Default)]
pub(crate) struct Phrases {
    pending: Vec<f32>,
    quiet: usize,
    checked: usize,
    last_preview: usize,
    stable: String,
}

impl Phrases {
    pub(crate) fn feed<E>(
        &mut self,
        pcm: &[f32],
        preview: bool,
        mut decode: impl FnMut(&[f32]) -> Result<String, E>,
    ) -> Result<Option<(String, String)>, E> {
        let mut changed = false;
        for chunk in pcm.chunks(BLOCK) {
            self.pending.extend_from_slice(chunk);
            while let Some(block) = self.pending.get(self.checked..self.checked + BLOCK) {
                self.checked += BLOCK;
                if block.iter().all(|s| s.abs() < 0.001) {
                    self.quiet += 1;
                } else {
                    self.quiet = 0;
                }
                if self.quiet >= PAUSE || self.checked >= LIMIT {
                    // Prefer a low-energy boundary over cutting the middle of a word at the hard limit.
                    let boundary = if self.quiet >= PAUSE {
                        self.checked
                    } else {
                        self.boundary()
                    };
                    let phrase: Vec<_> = self.pending.drain(..boundary).collect();
                    self.commit(&phrase, &mut decode)?;
                    self.checked = 0;
                    self.quiet = 0;
                    self.last_preview = 0;
                    changed = true;
                }
            }
        }
        if preview && self.pending.len() >= self.last_preview + UPDATE {
            self.last_preview = self.pending.len();
            // Recompute the bounded unfinished phrase; no word deduplication across windows.
            let mut tentative = decode(&self.pending)?;
            if !self.stable.is_empty() && !tentative.is_empty() {
                tentative.insert(0, ' ');
            }
            return Ok(Some((self.stable.clone(), tentative)));
        }
        Ok((preview && changed).then(|| (self.stable.clone(), String::new())))
    }

    fn boundary(&self) -> usize {
        self.pending
            .chunks_exact(BLOCK)
            .enumerate()
            .skip((LIMIT - 2 * SAMPLE_RATE) / BLOCK)
            .min_by(|(_, a), (_, b)| {
                let energy = |block: &[f32]| block.iter().map(|v| v * v).sum::<f32>();
                energy(a).total_cmp(&energy(b))
            })
            .map_or(self.checked, |(index, _)| (index + 1) * BLOCK)
    }

    fn commit<E>(
        &mut self,
        pcm: &[f32],
        decode: &mut impl FnMut(&[f32]) -> Result<String, E>,
    ) -> Result<(), E> {
        if pcm.iter().any(|s| s.abs() >= 0.001) {
            let text = decode(pcm)?;
            if !text.is_empty() {
                if !self.stable.is_empty() {
                    self.stable.push(' ');
                }
                self.stable.push_str(&text);
            }
        }
        Ok(())
    }

    pub(crate) fn finish<E>(
        mut self,
        mut decode: impl FnMut(&[f32]) -> Result<String, E>,
    ) -> Result<String, E> {
        let tail = std::mem::take(&mut self.pending);
        self.commit(&tail, &mut decode)?;
        Ok(self.stable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strips_only_the_leading_language_and_decodes_scoped_digits() {
        assert_eq!(normalize(" <|yo|> Ẹ káàárọ̀ بк "), "Ẹ káàárọ̀ 68");
        assert_eq!(normalize("|en|> check <main>"), "check <main>");
        assert_eq!(normalize("<|ha|>"), "");
        assert_eq!(normalize("a |en|> b"), "a |en|> b");
    }
    #[test]
    fn pause_and_stop_keep_repetition_without_replaying_provisional_words() {
        for preview in [true, false] {
            let mut p = Phrases::default();
            let tentative = p
                .feed(&vec![0.2; UPDATE], preview, |_| {
                    Ok::<_, ()>("partial".into())
                })
                .unwrap();
            assert_eq!(tentative.is_some(), preview);
            let mut decode = |_: &[f32]| Ok::<_, ()>("repeat".into());
            p.feed(&[0.; PAUSE * BLOCK], preview, &mut decode).unwrap();
            p.feed(&[0.2; 1877], preview, &mut decode).unwrap();
            assert_eq!(p.finish(decode).unwrap(), "repeat repeat");
        }
    }
    #[test]
    fn preview_preserves_the_word_boundary_after_a_committed_phrase() {
        let mut phrases = Phrases::default();
        let mut decode = |_: &[f32]| Ok::<_, ()>("word".into());
        phrases.feed(&[0.2; BLOCK], true, &mut decode).unwrap();
        phrases
            .feed(&[0.; PAUSE * BLOCK], true, &mut decode)
            .unwrap();
        let (stable, tentative) = phrases
            .feed(&vec![0.2; UPDATE], true, &mut decode)
            .unwrap()
            .unwrap();
        assert_eq!(stable + &tentative, phrases.finish(decode).unwrap());
    }

    #[test]
    fn continuous_audio_is_bounded_and_each_sample_finalizes_once() {
        let mut total = 0;
        let mut decode = |samples: &[f32]| {
            assert!(samples.len() <= LIMIT);
            total += samples.len();
            Ok::<_, ()>("word".into())
        };
        let mut p = Phrases::default();
        for samples in vec![0.1; LIMIT * 5 + 99].chunks(7831) {
            p.feed(samples, false, &mut decode).unwrap();
        }
        p.finish(decode).unwrap();
        assert_eq!(total, LIMIT * 5 + 99);
    }
    #[test]
    fn silence_and_cancellation_never_become_words() {
        let mut p = Phrases::default();
        p.feed(&vec![0.; SAMPLE_RATE], false, |_| Err(())).unwrap();
        assert_eq!(p.finish(|_| Err(())), Ok(String::new()));
        assert!(
            Phrases::default()
                .feed(&vec![0.1; UPDATE], true, |_| Err(()))
                .is_err()
        );
    }
}
