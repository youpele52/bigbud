use super::*;

fn user(text: &str) -> UserCodexConfig {
    let mut config = UserCodexConfig::default();
    config.scan(text);
    config
}

#[test]
fn adds_hooks_and_notify_only_where_the_user_has_none() {
    let helper = Path::new("/opt/it's \"bb\"");
    let args = codex_args(helper, &["exec".into()], &UserCodexConfig::default());
    let args = args.unwrap_or_default();
    assert_eq!(args.len(), 12);
    assert_eq!(
        args.get(5).map(String::as_str),
        Some(
            r#"hooks.Stop=[{hooks=[{type="command",command="'/opt/it'\"'\"'s \"bb\"' --terminal-hook-codex",timeout=1}]}]"#
        )
    );
    assert_eq!(
        args.last().map(String::as_str),
        Some(r#"notify=["/opt/it's \"bb\"","--terminal-hook-codex-notify"]"#)
    );

    let only_notify =
        codex_args(helper, &[], &user("[[hooks.Stop]]\nmatcher = \"\"")).unwrap_or_default();
    assert_eq!(only_notify.len(), 2);
    let only_hooks = codex_args(helper, &[], &user("notify = [\"x\"]")).unwrap_or_default();
    assert_eq!(only_hooks.len(), 10);
    assert!(codex_args(helper, &[], &user("notify=[\"x\"]\n[hooks]")).is_none());
    assert!(
        codex_args(
            helper,
            &[
                "-c".into(),
                "notify=[]".into(),
                "--config=hooks.Stop=[]".into()
            ],
            &UserCodexConfig::default()
        )
        .is_none()
    );
    assert!(codex_args(Path::new("relative"), &[], &UserCodexConfig::default()).is_none());
}

#[test]
fn scan_ignores_unrelated_keys() {
    let config = user("model = \"o3\"\nnotifications = true\n# hooks are nice");
    assert!(!config.hooks && !config.notify);
}
