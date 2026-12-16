#[derive(Clone, Copy, Debug)]
pub(crate) struct Metadata {
    pub engine_id: &'static str,
    pub name: &'static str,
    pub languages: &'static [&'static str],
    pub live: bool,
    pub license: &'static str,
    pub hint: HintProfile,
    pub auto: bool,
    pub ranking: Ranking,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum HintProfile {
    None,
    Base,
    Whisper,
    Nemotron,
    Qwen,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Ranking {
    pub default: u8,
    pub regional: &'static [LanguageRank],
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct LanguageRank {
    pub language: &'static str,
    pub rank: u8,
}

pub(crate) fn valid_language_tag(tag: &str) -> bool {
    tag.len() <= 32
        && !tag.is_empty()
        && tag.split('-').enumerate().all(|(index, segment)| {
            if index == 0 {
                (2..=8).contains(&segment.len())
                    && segment.bytes().all(|byte| byte.is_ascii_alphabetic())
            } else {
                ((2..=8).contains(&segment.len())
                    && segment.bytes().all(|byte| byte.is_ascii_alphabetic()))
                    || (segment.len() == 3 && segment.bytes().all(|byte| byte.is_ascii_digit()))
            }
        })
}

pub(crate) fn valid_language(language: &str) -> bool {
    language.eq_ignore_ascii_case("auto") || valid_language_tag(language)
}

impl Metadata {
    pub fn is_valid(&self) -> bool {
        if self.engine_id != "transcribe-cpp-0.6.0"
            || self.name.trim().is_empty()
            || self.license.trim().is_empty()
            || self.languages.iter().any(|tag| {
                tag.eq_ignore_ascii_case("auto") || (*tag != "*" && !valid_language_tag(tag))
            })
            || self.languages.iter().enumerate().any(|(index, tag)| {
                self.languages
                    .iter()
                    .take(index)
                    .any(|previous| previous.eq_ignore_ascii_case(tag))
            })
        {
            return false;
        }
        self.ranking
            .regional
            .iter()
            .enumerate()
            .all(|(index, rank)| {
                (rank.language.eq_ignore_ascii_case("auto") && self.auto
                    || valid_language_tag(rank.language))
                    && !self
                        .ranking
                        .regional
                        .iter()
                        .take(index)
                        .any(|previous| previous.language.eq_ignore_ascii_case(rank.language))
                    && (rank.language == "auto" && self.auto
                        || self.languages.contains(&"*")
                        || self.languages.iter().any(|language| {
                            language.eq_ignore_ascii_case(rank.language)
                                || rank
                                    .language
                                    .split_once('-')
                                    .is_some_and(|(base, _)| language.eq_ignore_ascii_case(base))
                        }))
            })
    }

    pub fn rank(&self, language: &str) -> u8 {
        self.ranking
            .regional
            .iter()
            .find(|rank| rank.language.eq_ignore_ascii_case(language))
            .or_else(|| {
                language.split_once('-').and_then(|(base, _)| {
                    let base = if base.eq_ignore_ascii_case("nb") {
                        "no"
                    } else {
                        base
                    };
                    self.ranking
                        .regional
                        .iter()
                        .find(|rank| rank.language.eq_ignore_ascii_case(base))
                })
            })
            .map_or(self.ranking.default, |rank| rank.rank)
    }
}
