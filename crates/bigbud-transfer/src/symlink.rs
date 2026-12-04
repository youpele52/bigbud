/// Returns whether a relative symlink target resolves lexically within the transfer root.
pub fn keep_link(entry_path: &[u8], target: &[u8]) -> bool {
    if crate::manifest::validate_relative(entry_path).is_err()
        || target.is_empty()
        || target.first() == Some(&b'/')
        || target.contains(&0)
        || entry_path.is_empty()
        || entry_path.first() == Some(&b'/')
    {
        return false;
    }
    let mut depth = 0usize;
    let mut components = entry_path.split(|byte| *byte == b'/').peekable();
    while components.next().is_some() {
        if components.peek().is_some() {
            depth = depth.saturating_add(1);
        }
    }
    for component in target.split(|byte| *byte == b'/') {
        match component {
            b"" | b"." => {}
            b".." => {
                if depth == 0 {
                    return false;
                }
                depth -= 1;
            }
            _ => depth = depth.saturating_add(1),
        }
    }
    true
}
