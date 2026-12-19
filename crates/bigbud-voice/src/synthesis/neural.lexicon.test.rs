use super::{Lexicon, chunks};

fn fixture(delimiter: &str) -> Lexicon {
    let mut entries: Vec<String> = ('a'..='z').map(|c| format!("{c}{delimiter}{c}")).collect();
    for (word, sounds) in [
        ("agent", "a t"),
        ("discover", "d r"),
        ("translate", "t t"),
        ("format", "f t"),
        ("copy", "k i"),
        ("sub", "s b"),
        ("open", "o p"),
        ("code", "k d"),
        ("cod", "k o d"),
        ("use", "u z"),
        ("us", "u s"),
        ("run", "r n"),
        ("server", "s r"),
        ("http", "wrong"),
        ("co", "k o"),
        ("cafe", "k f"),
        ("zero", "z"),
        ("one", "w"),
        ("two", "t"),
        ("version", "v r"),
        ("point", "p"),
        ("walk", "w k"),
        ("test", "t ɛ s t"),
        ("hello", "hˈ e"),
        ("cloud", "k l"),
        ("box", "b k"),
        ("un", "u n"),
        ("title", "t l"),
        ("gig", "g g"),
        ("hertz", "h z"),
        ("three", "t h"),
    ] {
        entries.push(format!("{word}{delimiter}{sounds}"));
    }
    let tokens = " abcdefghijklmnopqrstuvwxyzɪŋˈ.,!?"
        .chars()
        .enumerate()
        .map(|(i, c)| format!("{c} {i}\n"))
        .collect::<String>();
    Lexicon::new(entries.join("\n"), &tokens).unwrap()
}
fn phones(lex: &Lexicon, text: &str) -> String {
    lex.encode(text)
        .unwrap()
        .into_iter()
        .map(|code| char::from_u32(code as u32).unwrap())
        .collect()
}

#[test]
fn resolves_the_eight_skipped_words_for_both_pack_formats() {
    for delimiter in [" ", " || "] {
        let lex = fixture(delimiter);
        assert_eq!(
            phones(
                &lex,
                "CLI subagents OpenCode discovers translates agents formats copies."
            ),
            "c l i sb ats op kd drz tts ats fts kiz."
        );
        assert_eq!(phones(&lex, "walked walking"), "wkt wkɪŋ");
        assert_eq!(phones(&lex, "Hello café v0.1.2"), "hˈe kf vr z p w p t");
        assert_eq!(phones(&lex, "OpenAgent xxQ"), "op at x x q");
    }
}

#[test]
fn unsupported_sounds_and_incomplete_aliases_spell_the_whole_original() {
    let lex = fixture(" ");
    assert_eq!(phones(&lex, "test codex"), "t e s t c o d e x");
    assert_eq!(phones(&lex, "..."), "");
    assert_eq!(phones(&lex, "agent."), "at.");
}

#[test]
fn long_identifiers_are_bounded_without_truncating_the_end() {
    let lex = fixture(" || ");
    let encoded = lex.encode(&"w".repeat(256)).unwrap();
    let parts = chunks(&encoded).collect::<Vec<_>>();
    assert!(parts.len() > 1 && parts.iter().all(|p| p.len() <= 350));
    assert_eq!(parts.join(&32), encoded);
    assert_eq!(chunks(&[]).count(), 0);
}

#[test]
fn resolves_verb_stems_initialisms_and_unsupported_punctuation() {
    for delimiter in [" ", " || "] {
        let lex = fixture(delimiter);
        assert_eq!(phones(&lex, "openHTTP"), "op h t t p");
        assert_eq!(phones(&lex, "coded using running"), "kdɪd uzɪŋ rnɪŋ");
        assert_eq!(
            phones(&lex, "HTTPServer: hello; agent"),
            "h t t p sr, hˈe, at"
        );
    }
}
#[test]
fn only_splits_when_over_the_token_budget() {
    for length in [349, 350, 351] {
        let mut input = vec![97; length];
        input[150] = 32;
        let parts = chunks(&input).collect::<Vec<_>>();
        assert_eq!(parts.len(), if length > 350 { 2 } else { 1 });
        assert_eq!(parts.join(&32), input);
    }
}

#[test]
fn exact_fallback_phones_require_full_alphabet_support_and_never_override_a_pack() {
    let mut lex = fixture(" || ");
    assert_eq!(phones(&lex, "her"), "h e r");
    lex.alphabet.extend(['ɜ', 'ɹ']);
    assert_eq!(phones(&lex, "her per"), "hɜɹ pɜɹ");
    let native = Lexicon::new("her || h e".into(), "h 0\ne 1\nɜ 2\nɹ 3").unwrap();
    assert_eq!(phones(&native, "her"), "he");
}

#[test]
fn aliases_use_lowercase_and_inflected_components_without_silent_spelling() {
    for delimiter in [" ", " || "] {
        let lex = fixture(delimiter);
        assert_eq!(
            phones(&lex, "icloud xbox untitled 3GHz"),
            "i kl x bk un tld th gg a hz"
        );
        for word in ["icloud", "xbox", "untitled", "CLI"] {
            assert!(lex.resolves_without_spelling(word));
        }
        assert!(!lex.resolves_without_spelling("codex"));
        assert!(!lex.resolves_without_spelling("her"));
    }
}
