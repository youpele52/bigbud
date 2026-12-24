#[path = "text.edges.test.rs"]
mod edges;

use super::ReadingOptions;
fn next_phrase(
    text: &str,
    offset: usize,
    finished: bool,
    code: bool,
    paths: bool,
    urls: bool,
) -> Option<(String, usize)> {
    super::next_phrase(
        text,
        offset,
        finished,
        false,
        ReadingOptions {
            blocks: code,
            inline: code,
            paths,
            urls,
        },
    )
}

fn next(text: &str, offset: usize, finished: bool) -> Option<(String, usize)> {
    next_phrase(text, offset, finished, false, false, false)
}

fn read_all(text: &str, inline: bool, stream: bool) -> String {
    let mut offset = 0;
    let mut spoken = Vec::new();
    let options = ReadingOptions {
        inline,
        ..ReadingOptions::default()
    };
    for end in text
        .char_indices()
        .map(|(i, _)| i)
        .filter(|_| stream)
        .chain([text.len()])
    {
        let prefix = text.get(..end).unwrap();
        while let Some((phrase, after)) =
            super::next_phrase(prefix, offset, end == text.len(), stream, options)
        {
            assert!(after > offset && prefix.is_char_boundary(after));
            assert!(phrase.chars().count() <= 256);
            offset = after;
            if !phrase.is_empty() {
                spoken.push(phrase);
            }
        }
    }
    assert_eq!(offset, text.len());
    spoken.join(" ")
}

#[test]
fn distinguishes_prose_from_noise_and_hidden_gaps() {
    let text = "index this and and that or or but but.\n2026. A year.\nindex abc123..deadbeef 100644\n1. A list.";
    assert_eq!(
        read_all(text, false, false),
        "index this and and that or or but but. 2026. A year. A list."
    );
    assert_eq!(
        read_all(
            "and `x` and and or /tmp/a or but https://secret but.",
            false,
            false
        ),
        "and and or but."
    );
}

#[test]
fn unfinished_markup_recovers_prose_without_exposing_targets() {
    let text = "Read [guide](https://hidden now.\nTry [this](ordinary prose.\nA `broken /tmp/private and https://hidden still speaks.";
    for stream in [false, true] {
        assert_eq!(
            read_all(text, false, stream),
            "Read guide now. Try this ordinary prose. A broken and still speaks."
        );
    }
    assert_eq!(next("Look `again.\n\n", 0, false).unwrap().0, "Look again.");
}

#[test]
fn exact_tick_runs_and_multiline_spans_are_not_fences() {
    assert_eq!(next("`secret\nmore. words", 0, false), None);
    let text = "```secret `` more``` Visible.\nBefore `secret\nstill hidden. More` after.\nDone.";
    for stream in [false, true] {
        assert_eq!(
            read_all(text, false, stream),
            "Visible. Before after. Done."
        );
        assert_eq!(
            read_all(text, true, stream),
            "secret `` more Visible. Before secret still hidden. More after. Done."
        );
    }
}

#[test]
fn long_spans_resume_with_source_offsets_and_filters() {
    let words = "café 東京 ".repeat(45);
    let visible = format!("{words}again {words}done");
    let label =
        format!("[{words}`secret` again /private/a {words}https://secret done](https://target(x))");
    let code = format!("`{words}again\n/private/a {words}https://secret done`");
    for stream in [false, true] {
        assert_eq!(read_all(&label, false, stream), visible);
        assert_eq!(read_all(&code, true, stream), visible);
        assert_eq!(read_all(&code, false, stream), "");
    }
    let run = "é".repeat(600);
    assert_eq!(
        read_all(&format!("[{run}](hidden)"), false, false).replace(' ', ""),
        run
    );
}

#[test]
fn extracts_sentence_phrases_and_keeps_utf8_offsets_valid() {
    let text = "Café is ready. 東京 is next.";
    let (first, offset) = next(text, 0, true).unwrap();
    assert_eq!(first, "Café is ready.");
    assert!(text.is_char_boundary(offset));
    let (second, end) = next(text, offset, true).unwrap();
    assert_eq!(second, "東京 is next.");
    assert_eq!(end, text.len());
}

#[test]
fn emits_stable_sentences_before_the_line_finishes() {
    let partial = "First sentence. Still being typed";
    let (phrase, offset) = next(partial, 0, false).unwrap();
    assert_eq!(phrase, "First sentence.");
    assert_eq!(next(partial, offset, false), None);

    let complete = "First sentence. Still being typed\n";
    let (phrase, offset) = next(complete, 0, false).unwrap();
    assert_eq!(phrase, "First sentence.");
    let (remainder, _) = next(complete, offset, false).unwrap();
    assert_eq!(remainder, "Still being typed");
}

#[test]
fn skips_code_and_noise_but_preserves_link_labels() {
    let text =
        "```rust\nlet value = 1;\n```\n- Read [the guide](https://example.com).\n| a | b |\n";
    let (skipped, after_fence) = next(text, 0, false).unwrap();
    assert!(skipped.is_empty());
    assert!(after_fence > 0);
    let (skipped, after_code) = next(text, after_fence, false).unwrap();
    assert!(skipped.is_empty());
    let (skipped, after_close) = next(text, after_code, false).unwrap();
    assert!(skipped.is_empty());
    let (phrase, after_prose) = next(text, after_close, false).unwrap();
    assert_eq!(phrase, "Read the guide.");
    let (remainder, after_remainder) = next(text, after_prose, false).unwrap();
    assert!(remainder.is_empty());
    let (table, end) = next(text, after_remainder, false).unwrap();
    assert!(table.is_empty());
    assert_eq!(end, text.len());
}

#[test]
fn settings_can_include_code_paths_and_urls_independently() {
    let code = "```\nrun this\n```\n";
    let (_, first) = next_phrase(code, 0, true, true, false, false).unwrap();
    let (included, _) = next_phrase(code, first, true, true, false, false).unwrap();
    assert_eq!(included, "run this");

    let text = "See /tmp/notes and src/main.rs and https://example.com now.\n";
    let (default, _) = next_phrase(text, 0, true, false, false, false).unwrap();
    assert_eq!(default, "See and now.");
    let (with_path, _) = next_phrase(text, 0, true, false, true, false).unwrap();
    assert_eq!(with_path, "See /tmp/notes and src/main.rs and now.");
    let (with_url, _) = next_phrase(text, 0, true, false, false, true).unwrap();
    assert_eq!(with_url, "See and https://example.com now.");
}

#[test]
fn hidden_link_and_code_spans_never_reappear_after_the_returned_offset() {
    let link = "See [the guide](https://example.com) next. Later.";
    let (phrase, offset) = next(link, 0, true).unwrap();
    assert_eq!(phrase, "See the guide next.");
    assert!(offset > link.find("https://example.com").unwrap());
    assert_eq!(next(link, offset, true).unwrap().0, "Later.");

    let code = "Say `alpha beta` now. Later.";
    let (phrase, offset) = next_phrase(code, 0, true, true, false, false).unwrap();
    assert_eq!(phrase, "Say alpha beta now.");
    assert!(offset > code.find("alpha beta").unwrap());
    assert_eq!(
        next_phrase(code, offset, true, true, false, false)
            .unwrap()
            .0,
        "Later."
    );
}

#[test]
fn skips_multiple_path_sentences_without_splitting_on_filename_dots() {
    let text = "Use /tmp/first.rs. Then open src/second.txt. Done.";
    let (first, offset) = next(text, 0, true).unwrap();
    assert_eq!(first, "Use.");
    let (second, offset) = next(text, offset, true).unwrap();
    assert_eq!(second, "Then open.");
    assert_eq!(next(text, offset, true).unwrap().0, "Done.");
}

#[test]
fn handles_mixed_fence_markers_without_leaking_code() {
    let text = "```rust\nlet hidden = true;\n~~~\nstill hidden();\n```\nSpoken text.\n";
    let mut offset = 0;
    loop {
        let (phrase, next_offset) = next(text, offset, true).unwrap();
        assert!(next_offset > offset);
        if !phrase.is_empty() {
            assert_eq!(phrase, "Spoken text.");
            break;
        }
        offset = next_offset;
    }
}

#[test]
fn avoids_abbreviation_and_decimal_sentence_splits() {
    let text = "Dr. Smith measured 3.14 units. Then left.";
    let (first, offset) = next(text, 0, true).unwrap();
    assert_eq!(first, "Dr. Smith measured 3.14 units.");
    assert_eq!(next(text, offset, true).unwrap().0, "Then left.");
}

#[test]
fn caps_ordinary_phrases_at_256_characters() {
    let text = format!("{} tail\n", "word ".repeat(80));
    let (phrase, offset) = next(&text, 0, false).unwrap();
    assert!(phrase.chars().count() <= 256);
    assert!(offset < text.len());
    let (remainder, _) = next(&text, offset, false).unwrap();
    assert!(!remainder.is_empty());
}

#[test]
fn holds_incomplete_markdown_boundaries_until_the_line_is_ready() {
    assert_eq!(next("```rust", 0, false), None);
    assert_eq!(next("[guide](https://exam", 0, false), None);

    let complete = "[guide](https://example.com)\n";
    assert_eq!(next(complete, 0, false).unwrap().0, "guide");
}

#[test]
fn invalid_or_incomplete_offsets_wait_without_panicking() {
    assert_eq!(next("é", 1, true), None);
    assert_eq!(next("text", 5, true), None);
    assert_eq!(next("A partial", 0, false), None);
}

#[test]
fn timeout_flushes_only_stable_words_and_waits_for_markdown_and_decimals() {
    let timed = |text| super::next_phrase(text, 0, false, true, ReadingOptions::default());
    assert_eq!(timed("Still typing wor").unwrap().0, "Still typing");
    assert_eq!(timed("Still typing ").unwrap().0, "Still typing");
    assert_eq!(timed("Dr. Sm"), None);
    assert_eq!(timed("3."), None);
    assert_eq!(timed("[Secret label. over"), None);
    assert_eq!(timed("![Secret label. image]"), None);
    assert_eq!(timed("3.14 units. Next").unwrap().0, "3.14 units.");
}

#[test]
fn hard_limit_keeps_clusters_and_source_offsets_intact() {
    for cluster in ["e\u{301}", "👨‍👩‍👧‍👦", "🇳🇬", "👍🏽", "✌️", "क्‍ष"]
    {
        let prefix = "a".repeat(255);
        let text = format!("{prefix}{cluster}rest");
        let (first, offset) = next(&text, 0, true).unwrap();
        assert!(offset <= prefix.len());
        let (second, end) = next(&text, offset, true).unwrap();
        assert_eq!(end, text.len());
        assert_eq!(first + &second, text);
    }
}

#[test]
fn long_runs_of_combining_marks_and_joined_emoji_make_progress_at_cluster_edges() {
    for cluster in ["e\u{301}", "👨‍👩‍👧‍👦", "👍🏽"] {
        let source = cluster.repeat(300);
        let (phrase, offset) = next(&source, 0, true).unwrap();
        assert!(!phrase.is_empty());
        assert!(phrase.chars().count() <= 256);
        assert_eq!(offset % cluster.len(), 0);
    }
}

#[test]
fn link_labels_respect_independent_readback_filters() {
    let source = "Read [the guide](https://hidden.example) [https://private.example](https://hidden.example) [/private/doc](file:///doc) [`token`](https://hidden.example) now.";
    for (code, paths, urls, expected) in [
        (false, false, false, "Read the guide now."),
        (true, false, false, "Read the guide token now."),
        (false, true, false, "Read the guide /private/doc now."),
        (
            false,
            false,
            true,
            "Read the guide https://private.example now.",
        ),
    ] {
        let (phrase, offset) = next_phrase(source, 0, true, code, paths, urls).unwrap();
        assert_eq!(phrase, expected);
        assert_eq!(offset, source.len());
    }
    assert_eq!(
        next("Visit HTTPS://private.example now.", 0, true)
            .unwrap()
            .0,
        "Visit now."
    );
}

#[test]
fn inline_commands_and_versions_do_not_enable_fenced_code() {
    let options = ReadingOptions {
        inline: true,
        ..ReadingOptions::default()
    };
    let sample = "At `v0.1.2` on `main` run `hs doctor --assist` or `hs --dry-run`.";
    let (phrase, end) = super::next_phrase(sample, 0, true, false, options).unwrap();
    assert_eq!(
        phrase,
        "At v0.1.2 on main run hs doctor --assist or hs --dry-run."
    );
    assert_eq!(end, sample.len());
    let block = "```sh\nhs doctor --assist\n```";
    assert_eq!(
        super::next_phrase(block, 6, true, false, options)
            .unwrap()
            .0,
        ""
    );
    let blocks_only = ReadingOptions {
        blocks: true,
        ..ReadingOptions::default()
    };
    assert_eq!(
        super::next_phrase(block, 6, true, false, blocks_only)
            .unwrap()
            .0,
        "hs doctor --assist"
    );
    assert_eq!(
        super::next_phrase("On `main` now.", 0, true, false, blocks_only)
            .unwrap()
            .0,
        "On now."
    );
    assert_eq!(
        super::next_phrase("`hs doctor --ass", 0, false, true, options),
        None
    );
}

#[test]
fn inline_code_keeps_identifiers_and_honors_path_and_url_filters() {
    let sample = "Try `user_name` with `cat /tmp/example` or `curl https://example.com` and [`v0.1.2`](https://example.com).";
    for (paths, urls, expected) in [
        (false, false, "Try user_name with cat or curl and v0.1.2."),
        (
            true,
            false,
            "Try user_name with cat /tmp/example or curl and v0.1.2.",
        ),
        (
            false,
            true,
            "Try user_name with cat or curl https://example.com and v0.1.2.",
        ),
    ] {
        let options = ReadingOptions {
            inline: true,
            paths,
            urls,
            blocks: false,
        };
        assert_eq!(
            super::next_phrase(sample, 0, true, false, options)
                .unwrap()
                .0,
            expected
        );
    }
}
