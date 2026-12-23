use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString},
    io,
    os::windows::ffi::OsStrExt,
    path::Path,
};

// Do not inherit the agent's arbitrary environment (tokens, IPC settings, etc.).
const HOST: &[&str] = &[
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "USERPROFILE",
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "HOME",
    "USER",
    "LOGNAME",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "PUBLIC",
    "ALLUSERSPROFILE",
    "TEMP",
    "TMP",
    "PATH",
    "PATHEXT",
    "SHELL",
    "PSMODULEPATH",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "COMPUTERNAME",
];

pub(super) fn environment(entries: &[(String, String)]) -> io::Result<Vec<u16>> {
    let mut vars = HOST
        .iter()
        .filter_map(|&key| std::env::var_os(key).map(|value| (key.to_owned(), value)))
        .collect::<BTreeMap<String, OsString>>();
    for (name, value) in entries {
        if name.is_empty() || !name.is_ascii() || name.contains(['=', '\0']) || value.contains('\0')
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let key = name.to_ascii_uppercase();
        if matches!(
            key.as_str(),
            "SYSTEMROOT"
                | "SYSTEMDRIVE"
                | "WINDIR"
                | "COMSPEC"
                | "USERPROFILE"
                | "USERNAME"
                | "USERDOMAIN"
                | "HOMEDRIVE"
                | "HOMEPATH"
                | "HOME"
                | "USER"
                | "LOGNAME"
        ) {
            continue;
        }
        if key == "SHELL" && !(Path::new(value).is_absolute() && Path::new(value).is_file()) {
            continue;
        }
        if key == "PATH" && value.is_empty() {
            continue;
        }
        vars.insert(key, value.into());
    }
    let mut block = Vec::new();
    for (name, value) in vars {
        block.extend(name.encode_utf16());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

pub(super) fn wide(s: &OsStr) -> io::Result<Vec<u16>> {
    let mut result = s.encode_wide().collect::<Vec<_>>();
    if result.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    result.push(0);
    Ok(result)
}

// The host authorizes an exact shell path. Do not resolve a second candidate
// through PATH, the agent directory, or the workspace after that decision.
pub(super) fn executable(shell: &str) -> io::Result<&Path> {
    let path = Path::new(shell);
    if shell.contains(['"', '\0'])
        || !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(path)
}

/// Windows CRT quoting: double runs of backslashes before a quote or closing delimiter.
pub(super) fn command(shell: &str, args: &[String]) -> io::Result<Vec<u16>> {
    let mut line = format!("\"{shell}\"");
    for arg in args {
        line.push(' ');
        if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
            line.push_str(arg);
            continue;
        }
        line.push('"');
        let mut slashes = 0;
        for c in arg.chars() {
            if c == '\\' {
                slashes += 1;
                continue;
            }
            let count = if c == '"' { slashes * 2 + 1 } else { slashes };
            line.extend(std::iter::repeat_n('\\', count));
            slashes = 0;
            line.push(c);
        }
        line.extend(std::iter::repeat_n('\\', slashes * 2));
        line.push('"');
    }
    wide(OsStr::new(&line))
}
