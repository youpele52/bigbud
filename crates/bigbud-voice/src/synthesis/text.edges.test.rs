use super::{next_phrase, read_all};

#[test]
fn emphasis_preserves_link_labels_without_exposing_targets() {
    for stream in [false, true] {
        for marker in ["**", "_", "~~"] {
            let text = format!("Read {marker}[guide](https://example.com){marker} now.");
            assert_eq!(read_all(&text, false, stream), "Read guide now.");
        }
        let text =
            "Read **[guide](https://example.com)**, **[/tmp/private](dest)** and __`secret`__ now.";
        assert_eq!(read_all(text, false, stream), "Read guide, and now.");
        assert_eq!(
            read_all(
                "Hide **/tmp/private** and **https://secret** here.",
                false,
                stream
            ),
            "Hide and here."
        );
    }
    assert_eq!(
        read_all(
            "Hide **/tmp/private** and **https://secret**.",
            false,
            false
        ),
        "Hide and."
    );
    let source = "Read **[guide](https://example.com)** now.";
    assert_eq!(
        next_phrase(source, 0, true, false, false, true),
        Some(("Read guide now.".into(), source.len()))
    );
}

#[test]
fn omitted_inline_code_separates_words_but_not_punctuation() {
    for stream in [false, true] {
        for hidden in [
            "hidden",
            "src/file.rs",
            "https://example.com",
            "first\nsecond",
        ] {
            let source = format!("before`{hidden}`after, café`{hidden}`東京`{hidden}`.");
            assert_eq!(read_all(&source, false, stream), "before after, café 東京.");
        }
    }
}

#[test]
fn streamed_hidden_tail_never_reappears_after_a_phrase_cut() {
    let prefix = "Ready. before`hidden";
    let (first, offset) = next_phrase(prefix, 0, false, false, false, false).unwrap();
    assert_eq!(first, "Ready.");
    assert_eq!(
        next_phrase(prefix, offset, false, false, false, false),
        None
    );
    let source = format!("{prefix}`after`tail`.\n");
    assert_eq!(
        next_phrase(&source, offset, false, false, false, false),
        Some(("before after.".into(), source.len() - 1))
    );
    for suffix in [
        "`secret\nstill hidden`",
        "**[https://secret](target)**",
        "/tmp/private",
        "https://secret",
    ] {
        let source = format!("Ready. More {suffix}");
        assert_eq!(read_all(&source, false, true), "Ready. More");
        assert_eq!(
            read_all(&format!("{source} later."), false, true),
            "Ready. More later."
        );
    }
}

#[test]
fn a_retained_label_opener_hides_its_destination_after_eviction() {
    let source = "[ More](private-secret) Done.";
    assert_eq!(
        next_phrase(source, 1, true, true, true, true),
        Some(("More Done.".into(), source.len()))
    );
}

#[test]
fn many_unmatched_links_do_not_hide_a_later_valid_nested_link() {
    let text = format!("{}[guide](hidden(nested)) End.", "[x](".repeat(4096));
    let spoken = read_all(&text, false, false);
    assert_eq!(spoken.matches('x').count(), 4096);
    assert!(spoken.ends_with("guide End."));
}
