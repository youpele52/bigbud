//! Exercise the direct SSH save recipe’s metadata refusals.

use super::*;

#[test]
fn linux_never_replaces_the_original_without_reliable_metadata_inspection() {
    use std::os::unix::fs::MetadataExt;

    // Run the Linux shell branch even on macOS. The host probe and tool lookup are
    // the only overrides; the fake xattr probe can signal absent, present, or failed.
    let cases = [
        ("", "return 0", Refused::HostTool),
        ("getfacl", "return 0", Refused::HostTool),
        ("getfattr", "return 0", Refused::HostTool),
        ("getfacl getfattr", "return 1", Refused::HostTool),
        (
            "getfacl getfattr",
            "echo user.bigbud.test",
            Refused::Attributes,
        ),
    ];
    for (tools, list_xattrs, expected) in cases {
        let fixture = Fixture::new();
        let path = fixture.0.join("f.txt");
        fs::write(&path, b"base").unwrap();
        let before = fs::metadata(&path).unwrap();
        fs::write(
            fixture.0.join(format!(".bigbud-upload-{ID}.stage")),
            b"edit",
        )
        .unwrap();
        let begin = Step::Begin {
            resume: false,
            needed_kib: 1,
            base_size: 4,
        };
        let commit = Step::Commit {
            base_sha256: &hex(b"base"),
            result_sha256: &hex(b"edit"),
            result_size: 4,
            lock: &lock_name("f.txt"),
        };
        let host = format!(
            r#"PATH=/usr/bin:/bin
uname() {{ echo Linux; }}
command() {{
  case "$1:$2" in
    -v:getfacl|-v:getfattr)
      case " {tools} " in *" $2 "*) return 0 ;; *) return 1 ;; esac ;;
  esac
  builtin_lookup "$@"
}}
getfacl() {{ return 0; }}
getfattr() {{ {list_xattrs}; }}
builtin_lookup() {{
  [ "$1" = -v ] || return 1
  [ -x "/usr/bin/$2" ] || [ -x "/bin/$2" ]
}}
"#
        );
        for step in [&begin, &commit] {
            let recipe = step.command(fixture.root(), "f.txt", ID);
            assert!(recipe.contains("PATH=/usr/bin:/bin"));
            let recipe = recipe.replacen("PATH=/usr/bin:/bin", &host, 1);
            let output = Command::new("/bin/sh")
                .args(["-c", &recipe])
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            assert_eq!(
                parse(&output.stdout),
                Some(Answer::Refused(expected.clone())),
                "{tools}"
            );
        }
        assert_eq!(fs::read(&path).unwrap(), b"base");
        assert_eq!(fs::metadata(&path).unwrap().ino(), before.ino());
        assert!(
            !fixture
                .0
                .join(format!(".bigbud-upload-{ID}.payload"))
                .exists()
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_refuses_a_file_with_an_extended_attribute_without_writing() {
    let fixture = Fixture::new();
    let path = fixture.0.join("f.txt");
    fs::write(&path, b"base").unwrap();
    assert!(
        Command::new("xattr")
            .args(["-wx", "com.bigbud.test", "0010ff"])
            .arg(&path)
            .status()
            .unwrap()
            .success()
    );
    let begin = Step::Begin {
        resume: false,
        needed_kib: 1,
        base_size: 4,
    };
    assert_eq!(
        local(fixture.root(), "f.txt", &begin),
        Ok(Answer::Refused(Refused::Attributes))
    );
    assert_eq!(fs::read(&path).unwrap(), b"base");
    assert!(staged(&fixture).is_empty());
}
