use super::is_allowed_url;

#[test]
fn accepts_allowlisted_links() {
    for href in [
        "https://bigbud.app",
        "https://bigbud.app/",
        "https://www.bigbud.app/download?from=moment#top",
        "https://BIGBUD.app/changelog",
        "https://github.com/youpele52/bigbud",
        "https://github.com/youpele52/bigbud/releases/tag/v0.5.0",
        "https://github.com/youpele52/bigbud?tab=readme",
    ] {
        assert!(is_allowed_url(href), "{href}");
    }
}

#[test]
fn rejects_everything_else() {
    for href in [
        "http://bigbud.app",
        "https://evil.app",
        "https://bigbud.app.evil.com",
        "https://evilbigbud.app",
        "https://bigbud.app:8443/",
        "https://user@bigbud.app/",
        "https://github.com/youpele52/bigbud-evil",
        "https://github.com/youpele52",
        "https://github.com/youpele52/bigbud/../other",
        "https://github.com/youpele52/bigbud/%2e%2e/other",
        "https://github.com/youpele52/bigbud\\..\\other",
        "https://bigbud.app/a b",
        "https://bigbüd.app",
        "javascript:alert(1)",
        "//bigbud.app",
        "",
    ] {
        assert!(!is_allowed_url(href), "{href}");
    }
    assert!(!is_allowed_url(&format!(
        "https://bigbud.app/{}",
        "a".repeat(2048)
    )));
}
