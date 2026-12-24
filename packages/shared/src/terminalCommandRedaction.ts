import {
  AUTH_HEADER_PATTERN,
  AWS_ACCESS_KEY_PATTERN,
  GOOGLE_API_KEY_PATTERN,
  JWT_PATTERN,
  QUOTED_AUTH_HEADER_PATTERN,
  TERMINAL_PREFIXED_TOKEN_PATTERN,
  UNDERSCORE_KEY_PATTERN,
  URL_CREDENTIALS_PATTERN,
} from "./secretPatterns";

const REDACTED = "[redacted]";

type Replacement = string | ((match: string, ...groups: string[]) => string);
type Rule = readonly [RegExp, Replacement];
type NameTest = (name: string) => boolean;

/** One shell word: a quoted string or an unquoted run up to whitespace or a command separator. */
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"';&|]+)`;
/** Rest of the current command, up to a separator or the end of the line. */
const SEGMENT = String.raw`[^;&|\n]*?`;
const ANY_NAME = String.raw`[A-Za-z_]\w*`;
/** Command position: line start, `;`, `|`, `(`, a standalone `&`, or after `export`. */
const COMMAND_POSITION = String.raw`(?:(?:^|[;|(]|(?:^|[\s&])&)\s*|\bexport\s+(?:-\w+\s+)*)`;

const SENSITIVE_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|KEY|CREDENTIAL|AUTH|_PWD$/iu;
const isSensitiveName: NameTest = (name) => SENSITIVE_NAME.test(name);
const anyName: NameTest = () => true;

/**
 * Matches forward from a command position over the whole run of assignments, then redacts the
 * named ones inside it. A lookbehind over the run would rescan it from every position, which is
 * quadratic on long lines.
 */
const ASSIGNMENT_RUN = new RegExp(
  String.raw`(${COMMAND_POSITION})((?:${ANY_NAME}=${VALUE}?\s+)*${ANY_NAME}=${VALUE}?)`,
  "gu",
);
const ONE_ASSIGNMENT = new RegExp(String.raw`(${ANY_NAME})=(${VALUE})?`, "gu");

function assignmentRules(test: NameTest): ReadonlyArray<Rule> {
  return [
    // `export NAME=…` and `NAME=… cmd`, including later assignments in the same prefix.
    [
      ASSIGNMENT_RUN,
      (_match, position = "", run = "") =>
        position +
        run.replace(ONE_ASSIGNMENT, (assignment, name: string, value?: string) =>
          value !== undefined && test(name) ? `${name}=${REDACTED}` : assignment,
        ),
    ],
    // fish `set -x NAME …` (any flag group containing `x`).
    [
      new RegExp(
        String.raw`(\bset\s+-[A-Za-z]*x[A-Za-z]*\s+(?:-[A-Za-z]+\s+)*)(${ANY_NAME})(\s+)[^\s;&|]${SEGMENT}(?=\s*(?:[;&|\n]|$))`,
        "gu",
      ),
      (match, prefix = "", name = "", space = "") =>
        test(name) ? `${prefix}${name}${space}${REDACTED}` : match,
    ],
    // PowerShell `$env:NAME = …`.
    [
      new RegExp(String.raw`(\$env:)(${ANY_NAME})(\s*=\s*)${VALUE}`, "gu"),
      (match, prefix = "", name = "", equals = "") =>
        test(name) ? `${prefix}${name}${equals}${REDACTED}` : match,
    ],
  ];
}

const SECRET_RULES: ReadonlyArray<Rule> = [
  [QUOTED_AUTH_HEADER_PATTERN, `$1$2${REDACTED}$1`],
  [AUTH_HEADER_PATTERN, `$1${REDACTED}`],
  [/(\bBearer\s+)(?!\[redacted\])[^\s"',;]+/gu, `$1${REDACTED}`],
  [URL_CREDENTIALS_PATTERN, (match) => `${match.slice(0, match.indexOf("://") + 3)}${REDACTED}@`],
  [UNDERSCORE_KEY_PATTERN, REDACTED],
  [TERMINAL_PREFIXED_TOKEN_PATTERN, REDACTED],
  [AWS_ACCESS_KEY_PATTERN, REDACTED],
  [GOOGLE_API_KEY_PATTERN, REDACTED],
  [JWT_PATTERN, REDACTED],
  // `-u user:pass` (curl and friends).
  [
    new RegExp(
      String.raw`(?<=^|\s)(-u\s*)(?:"[^":]+:[^"]+"|'[^':]+:[^']+'|[^\s:"';&|]+:[^\s"';&|]+)`,
      "gu",
    ),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(
      String.raw`(?<=^|\s)(--(?:password|pass|token|secret|api-key)(?:=(?=\S)|\s+(?=[^\s-])))${VALUE}`,
      "gu",
    ),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(String.raw`(\b(?:mysql|mariadb)[\w-]*\b${SEGMENT}\s-p)${VALUE}`, "gu"),
    `$1${REDACTED}`,
  ],
  [new RegExp(String.raw`(\bsshpass\b${SEGMENT}\s-p\s*)${VALUE}`, "gu"), `$1${REDACTED}`],
  [
    new RegExp(
      String.raw`(\bdocker\s+login\b${SEGMENT}\s(?:-p\s*|--password(?:=|\s+)))${VALUE}`,
      "gu",
    ),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(
      String.raw`(\bhtpasswd\b${SEGMENT}\s-[A-Za-z]*b[A-Za-z]*\s(?:[^;&|\n]*\s)?)${VALUE}(?=\s*(?:[;&|\n]|$))`,
      "gu",
    ),
    `$1${REDACTED}`,
  ],
  // `password=…` labels inside arguments: `--from-literal=password=…`, `-d password=…`.
  [
    new RegExp(
      String.raw`((?<![A-Za-z0-9])(?:token|secret|password|passwd|api[_-]?key)\s*[:=]\s*)${VALUE}`,
      "giu",
    ),
    `$1${REDACTED}`,
  ],
  ...assignmentRules(isSensitiveName),
];

/** Extra rules for text sent to a model; these also hit ordinary values, so they are not secret. */
const MODEL_RULES: ReadonlyArray<Rule> = [
  ...assignmentRules(anyName),
  [
    new RegExp(
      String.raw`(?<=^|\s)(--(?:(?:pass|token|secret)[\w-]*|api-key)(?:=(?=\S)|\s+(?=[^\s-])))${VALUE}`,
      "gu",
    ),
    `$1${REDACTED}`,
  ],
  [new RegExp(String.raw`(?<=^|\s)(-p\s+(?=[^\s-]))${VALUE}`, "gu"), `$1${REDACTED}`],
  // URL query values named like a credential; the rest of the URL is kept.
  [
    /(?<=:\/\/[^\s"'?#]*\?(?:[^\s"'#]*&)?)([^\s"'&#=?]*(?:token|key|sig|password|auth)[^\s"'&#=]*=)[^\s"'&#]+/giu,
    `$1${REDACTED}`,
  ],
];

function applyRules(text: string, rules: ReadonlyArray<Rule>): string {
  let next = text;
  for (const [pattern, replacement] of rules) {
    next =
      typeof replacement === "string"
        ? next.replace(pattern, replacement)
        : next.replace(pattern, replacement);
  }
  return next;
}

/**
 * True when a command line carries a credential: known token formats, auth headers, URL or
 * `-u` credentials, password flags, and assignments to secret-named variables. Such commands
 * are never stored or shown as history suggestions.
 */
export function isSecretTerminalCommand(text: string): boolean {
  // `search` and `replace` ignore the `g` flag's `lastIndex`, so shared patterns stay stateless.
  return SECRET_RULES.some(([pattern, replacement]) =>
    typeof replacement === "string"
      ? text.search(pattern) !== -1
      : text.replace(pattern, replacement) !== text,
  );
}

/**
 * Redacts a command line before it is sent to a model: every secret rule, plus every
 * assignment value, values after `-p`/`--pass*`/`--token*`/`--secret*`, and credential-named
 * URL query values.
 */
export function redactTerminalCommand(text: string): string {
  return applyRules(applyRules(text, SECRET_RULES), MODEL_RULES);
}
