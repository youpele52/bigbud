use super::discovery::revalidate_homebrew_proof;
use super::runner::version_output;
use crate::{InstallationProof, ToolId};

fn version_matches(output: &[u8], prefix: &str, expected: &str) -> bool {
    std::str::from_utf8(output)
        .ok()
        .and_then(|text| text.lines().next())
        .and_then(|line| line.strip_prefix(prefix))
        .and_then(|rest| rest.split_ascii_whitespace().next())
        == Some(expected)
}

pub(crate) fn verify(proof: &InstallationProof) -> Result<String, &'static str> {
    if !crate::selection::adapter_qualified(proof) {
        return Err("unsupported formula probe");
    }
    let target = revalidate_homebrew_proof(proof)?;
    let expected = proof
        .observed_version
        .as_deref()
        .ok_or("no installed version")?;
    let prefix = match proof.tool {
        ToolId::GitHubCli => "gh version ",
        ToolId::Tesseract => "tesseract ",
        ToolId::Poppler => "pdftotext version ",
        _ => return Err("no version probe"),
    };
    let poppler = proof.tool == ToolId::Poppler;
    if !version_matches(&version_output(&target, poppler)?, prefix, expected) {
        return Err("selected utility failed version verification");
    }
    if poppler {
        let renderer = target.with_file_name("pdftoppm");
        if !renderer.is_file()
            || renderer.canonicalize().ok().as_ref() != Some(&renderer)
            || !version_matches(
                &version_output(&renderer, true)?,
                "pdftoppm version ",
                expected,
            )
        {
            return Err("Poppler renderer failed version verification");
        }
    }
    revalidate_homebrew_proof(proof)?;
    Ok(expected.to_owned())
}

#[test]
fn requires_exact_tool_and_version_on_first_line() {
    assert!(version_matches(
        b"gh version 2.8.0 (date)\nmore",
        "gh version ",
        "2.8.0"
    ));
    assert!(version_matches(
        b"pdftoppm version 25.11.0\n",
        "pdftoppm version ",
        "25.11.0"
    ));
    assert!(!version_matches(
        b"tesseract 2.8.0-beta",
        "tesseract ",
        "2.8.0"
    ));
    assert!(!version_matches(
        b"warning\ngh version 2.8.0",
        "gh version ",
        "2.8.0"
    ));
    assert!(!version_matches(
        b"pdftotext version 25.11.0",
        "pdftoppm version ",
        "25.11.0"
    ));
}
