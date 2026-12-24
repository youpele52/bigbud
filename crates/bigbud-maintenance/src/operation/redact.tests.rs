use super::{MAX_BYTES, plain, report};
use crate::context::Context;
use crate::context::fixture::Sandbox;

fn context() -> (Sandbox, Context) {
    let sandbox = Sandbox::new();
    let mut context = sandbox.context.clone();
    context.env.insert("USER".into(), "maria".into());
    context.home = Some(sandbox.root.join("maria"));
    (sandbox, context)
}

#[test]
fn hides_credentials_addresses_and_places() {
    let (_sandbox, context) = context();
    let home = context.home.clone().expect("home");
    for secret in [
        "Authorization: Basic abc123".to_owned(),
        "sent authorization: Token zzz yyy".to_owned(),
        "using Bearer abc.def".to_owned(),
        "GITHUB_TOKEN=abc123".to_owned(),
        "password: abc123".to_owned(),
        "--token abc123".to_owned(),
        r#"{"api_key":"abc123"}"#.to_owned(),
        "https://maria:abc123@proxy.example:8080/x".to_owned(),
        "HTTP=http://proxy.example:1,ALL=http://maria:abc123@proxy.example:2".to_owned(),
        "http://maria:abc123#zz@proxy.example:8080".to_owned(),
        "via maria:abc123@proxy.example:8080".to_owned(),
        "https://example.com/file?sig=abc123#abc123".to_owned(),
        "key sk-abc123def456 ended".to_owned(),
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abc123".to_owned(),
        "maria.abc123@mail.example.com".to_owned(),
        "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----".to_owned(),
        "/Users/abc123/Library".to_owned(),
        "chown maria x; no zzz".replace("no zzz", "done"),
        format!("{}/abc", home.display()),
    ] {
        let (output, _) = report(&context, &secret);
        for private in ["abc123", "yyy", "abc.def", "maria", "bigbud-maintenance"] {
            assert!(!output.contains(private), "{secret} became {output}");
        }
    }
}

#[test]
fn keeps_what_a_repair_needs() {
    let (_sandbox, context) = context();
    for line in [
        "Error: gh 2.104.0 -> 2.108.0: No space left on device",
        "npm ERR! @openai/codex@0.179.0 EACCES /opt/homebrew/lib/node_modules",
        "curl: (6) Could not resolve host: ghcr.io",
        "GET https://registry.npmjs.org/@github/copilot 503",
        "/home/linuxbrew/.linuxbrew/Cellar/pango/1.57.0_1",
        "devin-3000.18.2-aarch64-apple-darwin.tar.gz",
    ] {
        assert_eq!(report(&context, line), (line.to_owned(), false));
    }
}

#[test]
fn removes_control_codes_and_fences() {
    let (_sandbox, context) = context();
    let text = "\u{1b}[31mred\u{1b}[0m\u{1b}]0;title\u{7} 10%\r20%\r\nok\u{202e}\n```\nrun this";
    assert_eq!(plain(text), "red 10%\n20%\nok\n```\nrun this");
    assert!(!report(&context, text).0.contains("```"));
}

#[test]
fn keeps_only_the_end_of_long_output() {
    let (_sandbox, context) = context();
    let many: String = (0..500).map(|line| format!("line {line}\n")).collect();
    let (output, truncated) = report(&context, &many);
    assert!(truncated && output.starts_with("line 300") && output.ends_with("line 499"));
    let wide = format!("{}\nend", "word ".repeat(MAX_BYTES));
    assert_eq!(report(&context, &wide), ("end".to_owned(), true));
}
