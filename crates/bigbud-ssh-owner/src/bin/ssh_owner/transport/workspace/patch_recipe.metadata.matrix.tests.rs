//! Regression (4e45c7cfa7, "Fixed remote saves on Linux hosts without acl and attr"): Direct
//! SSH patch saves were refused `hostTool` on every Linux host lacking `getfacl`/`getfattr`
//! (minimal Debian, Ubuntu, Alpine), because `require_no_metadata` demanded both. The matrix
//! below pins every host tool set against every kind of file, through a fake PATH holding stub
//! tools, so it runs on any machine (macOS CI included).

use super::hostbin::HostBin;
use super::*;

#[derive(Clone, Copy, Debug)]
enum Tools {
    GetfaclAndGetfattr,
    GetfattrOnly,
    Python3Only,
    None,
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    Plain,
    UserXattr,
    Acl,
    SelinuxOnly,
    XattrUnsupported,
    /// getfattr fails for another reason (here: permission denied); python3 can still list.
    GetfattrFails,
}

impl Kind {
    /// What `getfattr -m - --absolute-names` prints and exits with for this file.
    fn getfattr(self) -> &'static str {
        match self {
            Self::Plain => "exit 0",
            Self::UserXattr => "printf '# file: f\\nuser.bigbud.test\\n\\n'",
            Self::Acl => "printf '# file: f\\nsystem.posix_acl_access\\n\\n'",
            Self::SelinuxOnly => "printf '# file: f\\nsecurity.selinux\\n\\n'",
            Self::XattrUnsupported => "echo 'f: Operation not supported' >&2; exit 1",
            Self::GetfattrFails => "echo 'f: Permission denied' >&2; exit 1",
        }
    }

    /// How the recipe's python3 `os.listxattr` check exits (3: has metadata); an ENOTSUP
    /// filesystem counts as none.
    fn python3(self) -> u8 {
        match self {
            Self::UserXattr | Self::Acl => 3,
            Self::Plain | Self::SelinuxOnly | Self::XattrUnsupported | Self::GetfattrFails => 0,
        }
    }
}

/// `None` means the save goes through.
fn expected(tools: Tools, kind: Kind) -> Option<Refused> {
    match (tools, kind) {
        (Tools::None, _) => Some(Refused::HostTool),
        (_, Kind::UserXattr | Kind::Acl) => Some(Refused::Attributes),
        // Deliberate: getfattr's ENOTSUP means no xattrs can exist, as python3's does, so a
        // filesystem without xattr support saves with either tool. Any other getfattr failure
        // proves nothing: without python3 to fall back to, the save is refused.
        (Tools::GetfaclAndGetfattr | Tools::GetfattrOnly, Kind::GetfattrFails) => {
            Some(Refused::HostTool)
        }
        _ => None,
    }
}

fn host(tools: Tools, kind: Kind) -> HostBin {
    let bin = HostBin::linux();
    if matches!(tools, Tools::GetfaclAndGetfattr) {
        // Never needed: ACLs are system.posix_acl_* xattrs. A wrong answer would show.
        bin.stub("getfacl", "echo '# getfacl must not decide'; exit 1");
    }
    if matches!(tools, Tools::GetfaclAndGetfattr | Tools::GetfattrOnly) {
        bin.stub(
            "getfattr",
            &format!(
                r#"[ "$1 $2 $3 $4" = "-m - --absolute-names --" ] || exit 9
{}"#,
                kind.getfattr()
            ),
        );
    }
    if matches!(tools, Tools::Python3Only) {
        // Only the recipe's own isolated listxattr check is answered.
        bin.stub(
            "python3",
            &format!(
                r#"[ "$1 $2" = "-I -c" ] || exit 9
case "$3" in *os.listxattr*security.selinux*) ;; *) exit 9 ;; esac
[ -f "$4" ] || exit 9
exit {}"#,
                kind.python3()
            ),
        );
    }
    bin
}

/// Begin then commit of an already sealed stage, like the owner's first and last steps.
fn begin_and_commit(bin: &HostBin) -> (Fixture, Vec<Option<Answer>>) {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    let begin = Step::Begin {
        resume: false,
        needed_kib: 1,
        base_size: 4,
    };
    let (base, edit, lock) = (hex(b"base"), hex(b"edit"), lock_name("f.txt"));
    let commit = Step::Commit {
        base_sha256: &base,
        result_sha256: &edit,
        result_size: 4,
        lock: &lock,
    };
    let mut answers = Vec::new();
    for step in [&begin, &commit] {
        let stage = fixture.0.join(format!(".bigbud-upload-{ID}.stage"));
        fs::write(stage, b"edit").unwrap();
        answers.push(bin.run(fixture.root(), "f.txt", step));
    }
    (fixture, answers)
}

#[test]
fn regression_linux_metadata_matrix_every_tool_set_against_every_file_kind() {
    let tool_sets = [
        Tools::GetfaclAndGetfattr,
        Tools::GetfattrOnly,
        Tools::Python3Only,
        Tools::None,
    ];
    let kinds = [
        Kind::Plain,
        Kind::UserXattr,
        Kind::Acl,
        Kind::SelinuxOnly,
        Kind::XattrUnsupported,
        Kind::GetfattrFails,
    ];
    for tools in tool_sets {
        for kind in kinds {
            let case = format!("{tools:?} x {kind:?}");
            let (fixture, answers) = begin_and_commit(&host(tools, kind));
            let on_disk = fs::read(fixture.0.join("f.txt")).unwrap();
            match expected(tools, kind) {
                None => {
                    let saved = Some(Answer::Saved(hex(b"edit")));
                    assert_eq!(answers, vec![Some(Answer::Ok(0)), saved], "{case}");
                    assert_eq!(on_disk, b"edit", "{case}");
                }
                Some(refusal) => {
                    let refused = Some(Answer::Refused(refusal));
                    assert_eq!(answers, vec![refused.clone(), refused], "{case}");
                    assert_eq!(on_disk, b"base", "{case}: a refusal must write nothing");
                }
            }
        }
    }
}

#[test]
fn regression_a_plain_file_saves_end_to_end_when_python3_is_the_only_metadata_tool() {
    // The exact bug: no getfacl, no getfattr, python3 present → this used to be hostTool.
    let bin = host(Tools::Python3Only, Kind::Plain);
    let fixture = Fixture::new();
    fs::write(fixture.0.join("notes.txt"), b"hello\n").unwrap();
    let answers = super::hostbin::patch_save(&bin, &fixture, "notes.txt", b"hello\n", 5, b" world");
    let result = b"hello world\n";
    assert_eq!(
        answers.last(),
        Some(&Some(Answer::Saved(hex(result)))),
        "{answers:?}"
    );
    assert_eq!(fs::read(fixture.0.join("notes.txt")).unwrap(), result);
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}
