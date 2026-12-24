//! Takes the words of a typed command out of its output. Shells and tools repeat them when they
//! fail, and nobody can tell a password from any other word.

const HIDDEN: &str = "[redacted]";
/// Shorter words would hide unrelated text.
const SHORTEST: usize = 4;
/// The plain words of these commands are package names, which a repair needs.
const INSTALLERS: [&str; 18] = [
    "apt", "apt-get", "brew", "bun", "cargo", "dnf", "gem", "go", "mas", "npm", "pacman", "pip",
    "pip3", "pipx", "pnpm", "port", "uv", "yarn",
];
/// Options of those that take no value, so that the package after them stays readable.
const PLAIN_OPTIONS: [&str; 9] = [
    "-g",
    "--global",
    "-y",
    "--yes",
    "--cask",
    "--formula",
    "-U",
    "--upgrade",
    "--force",
];
const PLAIN_WORDS: [&str; 5] = ["install", "latest", "self-update", "update", "upgrade"];

pub(crate) fn hide_values(command: &str, output: &str) -> String {
    // On a syntax error the shell prints the line itself.
    let lines = command.lines().map(str::trim);
    let mut values: Vec<String> = std::iter::once(command.trim())
        .chain(lines)
        .filter(|line| line.contains(char::is_whitespace))
        .map(str::to_owned)
        .chain(private_words(command))
        .filter(|value| value.len() >= SHORTEST && !PLAIN_WORDS.contains(&value.as_str()))
        .collect();
    // A longer value may contain a shorter one.
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    values
        .iter()
        .fold(output.to_owned(), |text, value| text.replace(value, HIDDEN))
}

fn private_words(command: &str) -> Vec<String> {
    let mut found = Vec::new();
    // Whether the current command's program was seen, is a known installer, and whether the last
    // word was an option that may take the next one as its value.
    let (mut started, mut known, mut after) = (false, false, false);
    for Word {
        text,
        quoted,
        place,
    } in words(command)
    {
        match place {
            Place::Starts => (started, known, after) = (false, false, false),
            Place::Resumes => (started, known, after) = (true, false, false),
            Place::Follows => {}
        }
        if let Some((_, rest)) = text.split_once("://") {
            // The address itself says what failed. Its query is hidden like any other one.
            let login = rest
                .split('/')
                .next()
                .and_then(|host| host.rsplit_once('@'));
            if let Some((login, _)) = login {
                add(&mut found, login);
            }
            after = false;
        } else if let Some((name, value)) = text.split_once('=') {
            add(&mut found, value);
            if quoted {
                add(&mut found, name);
            }
            after = false;
        } else if text.starts_with('-') && !quoted {
            // `-phunter2` holds its value in the same word.
            if !text.starts_with("--") {
                found.extend(text.get(2..).map(str::to_owned));
            }
            after = !PLAIN_OPTIONS.contains(&text.as_str());
        } else if !started && !quoted {
            if !matches!(text.as_str(), "env" | "sudo") {
                started = true;
                let name = text.rsplit('/').next().unwrap_or(&text);
                known = INSTALLERS.contains(&name);
            }
        } else {
            started = true;
            if quoted || after || !known || text.contains(':') {
                add(&mut found, &text);
            }
            after = false;
        }
    }
    found
}

/// A word and its parts, because a tool may repeat only the password of `name:password`.
fn add(found: &mut Vec<String>, text: &str) {
    found.push(text.to_owned());
    let edges = |letter: char| letter.is_whitespace() || ":=,;&?/\"'{}[]()".contains(letter);
    found.extend(text.split(edges).map(str::to_owned));
}

/// Where a word stands between the shell's own signs.
#[derive(Clone, Copy)]
enum Place {
    /// First word of a command.
    Starts,
    Follows,
    /// After an inner command. Which command it belongs to is not worth finding out.
    Resumes,
}

struct Word {
    text: String,
    quoted: bool,
    place: Place,
}

/// The words of a command without their quotes.
fn words(command: &str) -> Vec<Word> {
    let mut words = Vec::new();
    let mut word = Word {
        text: String::new(),
        quoted: false,
        place: Place::Starts,
    };
    let mut quote = None;
    let mut letters = command.chars();
    while let Some(letter) = letters.next() {
        let next = match letter {
            _ if quote == Some(letter) => {
                quote = None;
                continue;
            }
            '\'' | '"' if quote.is_none() => {
                quote = Some(letter);
                word.quoted = true;
                continue;
            }
            '\\' if quote != Some('\'') => {
                word.text.extend(letters.next());
                continue;
            }
            ';' | '|' | '&' | '\n' | '(' if quote.is_none() => Place::Starts,
            ')' | '`' if quote.is_none() => Place::Resumes,
            ' ' | '\t' | '<' | '>' if quote.is_none() => Place::Follows,
            other => {
                word.text.push(other);
                continue;
            }
        };
        if !word.text.is_empty() {
            words.push(std::mem::replace(
                &mut word,
                Word {
                    text: String::new(),
                    quoted: false,
                    place: next,
                },
            ));
        } else if !matches!(next, Place::Follows) {
            word.place = next;
        }
    }
    if !word.text.is_empty() {
        words.push(word);
    }
    words
}
