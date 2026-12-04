//! U33: agent-only hosts in a production (home-rooted) scope.

use super::*;

fn home(config: &str, files: &[(&str, &str, u32)]) -> io::Result<(Fixture, PathBuf)> {
    let fixture = Fixture::new()?;
    let root = fs::canonicalize(&fixture.0)?.join("home-u33");
    DirBuilder::new().mode(0o755).create(&root)?;
    DirBuilder::new().mode(0o700).create(root.join(".ssh"))?;
    for (name, text, mode) in files.iter().copied().chain([
        (".ssh/config", config, 0o600),
        (".ssh/known_hosts", "", 0o600),
    ]) {
        fs::write(root.join(name), text)?;
        fs::set_permissions(root.join(name), Permissions::from_mode(mode))?;
    }
    Ok((fixture, root))
}

fn production(root: &Path, alias: &str) -> Result<ResolvedConfig, ErrorCode> {
    let facts = RouteFacts::default().with_production();
    resolve_with_facts(&root.join(".ssh/config"), None, alias, &facts, true)
        .map_err(|failure| failure.code)
}

#[test]
fn an_agent_only_host_names_no_key_file_unless_its_agent_is_off() -> io::Result<()> {
    let (_fixture, root) = home(
        "Host op\n  HostName 10.9.0.9\n  User dev\n  IdentityAgent ~/.ssh/agent.sock\n\
         Host launcher\n  HostName 10.9.0.8\n  User dev\n\
         Host off\n  HostName 10.9.0.7\n  User dev\n  IdentityAgent none\n",
        &[],
    )?;
    let op = production(&root, "op").map_err(|code| io::Error::other(format!("{code:?}")))?;
    assert_eq!(op.identity, PathBuf::new());
    assert_eq!(
        op.identity_agent,
        IdentityAgent::Socket(root.join(".ssh/agent.sock"))
    );
    // No IdentityAgent: the launcher's agent may hold the key, as with plain ssh.
    let launcher =
        production(&root, "launcher").map_err(|code| io::Error::other(format!("{code:?}")))?;
    assert_eq!(launcher.identity, PathBuf::new());
    assert_eq!(production(&root, "off").err(), Some(UNSUPPORTED));
    Ok(())
}

#[test]
fn a_public_key_identity_names_the_agent_held_key() -> io::Result<()> {
    let public =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl op\n";
    let (_fixture, root) = home(
        "Host op\n  HostName 10.9.0.9\n  User dev\n  IdentityAgent ~/.ssh/agent.sock\n  \
         IdentityFile ~/.ssh/op.pub\n\
         Host loose\n  HostName 10.9.0.8\n  User dev\n  IdentityFile ~/.ssh/loose.pub\n",
        &[
            (".ssh/op.pub", public, 0o644),
            (".ssh/loose.pub", public, 0o666),
        ],
    )?;
    let op = production(&root, "op").map_err(|code| io::Error::other(format!("{code:?}")))?;
    assert_eq!(op.identity, root.join(".ssh/op.pub"));
    // A public key another account could rewrite is refused.
    assert_eq!(production(&root, "loose").err(), Some(UNSUPPORTED));
    Ok(())
}

#[test]
fn the_fixture_scope_still_refuses_a_host_without_a_key() -> io::Result<()> {
    let fixture = Fixture::new()?;
    fixture.write_config("Host picker\nHostName 127.0.0.1\nUser dev\nIdentityAgent none\n")?;
    assert!(matches!(fixture.resolve(), Err(UNSUPPORTED)));
    Ok(())
}
