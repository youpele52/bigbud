//! Exercise the direct SSH save recipe’s metadata refusals.

use super::*;

/// Runs begin then commit with the Linux branch forced: `tools` are the commands the host has,
/// `getfattr` and `python3` stand in for them (exit 3 from python3 means "has metadata").
fn linux_steps(tools: &str, getfattr: &str, python3: &str) -> (Fixture, Vec<Option<Answer>>) {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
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
    -v:getfacl|-v:getfattr|-v:python3)
      case " {tools} " in *" $2 "*) return 0 ;; *) return 1 ;; esac ;;
  esac
  builtin_lookup "$@"
}}
getfacl() {{ return 0; }}
getfattr() {{ {getfattr}; }}
python3() {{ {python3}; }}
builtin_lookup() {{
  [ "$1" = -v ] || return 1
  [ -x "/usr/bin/$2" ] || [ -x "/bin/$2" ]
}}
"#
    );
    let mut answers = Vec::new();
    for step in [&begin, &commit] {
        // begin clears staged files; commit publishes the sealed stage.
        fs::write(
            fixture.0.join(format!(".bigbud-upload-{ID}.stage")),
            b"edit",
        )
        .unwrap();
        let recipe = step.command(fixture.root(), "f.txt", ID);
        assert!(recipe.contains("PATH=/usr/bin:/bin"));
        let recipe = recipe.replacen("PATH=/usr/bin:/bin", &host, 1);
        let output = Command::new("/bin/sh")
            .args(["-c", &recipe])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        answers.push(parse(&output.stdout));
    }
    (fixture, answers)
}

#[test]
fn linux_never_replaces_the_original_without_reliable_metadata_inspection() {
    let cases = [
        // No way to list xattrs: refused (D16a). getfacl alone can't see user xattrs.
        ("", "return 0", "return 0", Refused::HostTool),
        ("getfacl", "return 0", "return 0", Refused::HostTool),
        // A failing getfattr falls back to python3; a failing python3 refuses.
        (
            "getfattr python3",
            "return 1",
            "return 1",
            Refused::HostTool,
        ),
        ("python3", "return 0", "return 2", Refused::HostTool),
        (
            "getfattr",
            "echo user.bigbud.test",
            "return 0",
            Refused::Attributes,
        ),
        (
            "getfattr",
            "echo system.posix_acl_access",
            "return 0",
            Refused::Attributes,
        ),
        ("python3", "return 0", "return 3", Refused::Attributes),
        (
            "getfattr python3",
            "return 1",
            "return 3",
            Refused::Attributes,
        ),
    ];
    for (tools, getfattr, python3, expected) in cases {
        let (fixture, answers) = linux_steps(tools, getfattr, python3);
        let refused = Some(Answer::Refused(expected.clone()));
        assert_eq!(
            answers,
            vec![refused.clone(), refused],
            "{tools} {getfattr} {python3}"
        );
        assert_eq!(fs::read(fixture.0.join("f.txt")).unwrap(), b"base");
        assert!(
            !fixture
                .0
                .join(format!(".bigbud-upload-{ID}.payload"))
                .exists()
        );
    }
}

#[test]
fn linux_saves_when_getfattr_or_python3_finds_no_metadata() {
    let cases = [
        ("getfattr", "echo \"# file: f\"; echo", "return 1"),
        ("getfattr", "echo security.selinux", "return 1"),
        ("python3", "return 1", "return 0"),
        ("getfattr python3", "return 1", "return 0"),
    ];
    for (tools, getfattr, python3) in cases {
        let (fixture, answers) = linux_steps(tools, getfattr, python3);
        assert_eq!(
            answers,
            vec![Some(Answer::Ok(0)), Some(Answer::Saved(hex(b"edit")))],
            "{tools} {getfattr} {python3}"
        );
        assert_eq!(fs::read(fixture.0.join("f.txt")).unwrap(), b"edit");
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
