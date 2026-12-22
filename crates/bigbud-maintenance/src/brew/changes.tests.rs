use super::parse;
use crate::protocol::ChangeKind::{self, Dependency, Dependent, Requested};

/// Recorded on 22 December 2026 with dependents visible.
const TESSERACT: &str = "==> Would upgrade 2 dependencies:
fribidi  1.0.16   -> 1.0.18
pango    1.57.0_1 -> 1.59.0
==> Would upgrade 1 requested outdated package
tesseract 5.5.2 -> 5.5.6 (10.5MB)
==> Would upgrade 2 dependents
ffmpeg       8.0.1   -> 9.1_1    (22MB)
ghostscript  10.05.1 -> 10.08.1  (42.9MB)
";
const GH: &str = "==> Would upgrade 1 requested outdated package\ngh 2.104.0 -> 2.108.0 (14MB)\n";

fn names(output: &str, requested: &str) -> Vec<(ChangeKind, String)> {
    parse(output, requested)
        .expect("known output")
        .into_iter()
        .map(|change| (change.kind, change.name))
        .collect()
}

/// D1: GitHub CLI checks failed because this heading has no colon.
#[test]
fn accepts_recorded_headings_with_and_without_a_colon() {
    for output in [GH.to_owned(), GH.replace("package\n", "package:\n")] {
        let changes = parse(&output, "gh").expect("recorded preview");
        let [change] = changes.as_slice() else {
            panic!("one change expected");
        };
        assert_eq!(change.from.as_deref(), Some("2.104.0"));
        assert_eq!(change.to, "2.108.0");
    }
}

/// D8: every package the upgrade changes is listed, dependents included.
#[test]
fn lists_every_package_in_the_recorded_tesseract_preview() {
    assert_eq!(
        names(TESSERACT, "tesseract"),
        [
            (Requested, "tesseract".to_owned()),
            (Dependency, "fribidi".to_owned()),
            (Dependency, "pango".to_owned()),
            (Dependent, "ffmpeg".to_owned()),
            (Dependent, "ghostscript".to_owned()),
        ]
    );
}

#[test]
fn a_new_dependency_has_no_old_version() {
    let output = format!("==> Would install 1 dependency for gh:\nlibfoo 1.1.1w (2MB)\n{GH}");
    let changes = parse(&output, "gh").expect("known output");
    let added = changes
        .iter()
        .find(|change| change.name == "libfoo")
        .expect("new dependency");
    assert_eq!((added.from.as_deref(), added.to.as_str()), (None, "1.1.1w"));
}

#[test]
fn a_repeated_summary_is_one_change() {
    let output = format!("==> Would upgrade 1 outdated package:\ngh 2.104.0 -> 2.108.0\n{GH}");
    assert_eq!(names(&output, "gh").len(), 1);
}

#[test]
fn anything_not_understood_rejects_the_plan() {
    for output in [
        format!("{GH}Something new happens\n"),
        format!("{GH}poppler 1.0 -> 2.0\n"),
        format!("{GH}==> Would remove 1 package\nold 1.0 -> 2.0\n"),
        GH.replace("upgrade 1", "upgrade 2"),
        GH.replace("(14MB)", "(14MB) and more"),
        GH.replace("gh 2", "other 2"),
        "gh 2.104.0 -> 2.108.0\n".to_owned(),
        format!("{GH}==> Would upgrade 1 dependency:\ngh 2.104.0 -> 2.109.0\n"),
    ] {
        assert_eq!(parse(&output, "gh"), Err("unknown_change"), "{output}");
    }
    let pinned = format!("{GH}==> 1 Pinned formula\npango 1.0 -> 2.0\n");
    assert_eq!(parse(&pinned, "gh"), Err("pinned"));
    assert_eq!(parse("", "gh"), Ok(Vec::new()));
}
