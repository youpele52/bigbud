import {
  CREDENTIAL_SCHEME_PATTERN,
  JWT_PATTERN,
  PREFIXED_TOKEN_PATTERN,
  SECRET_KEY_VALUE_PATTERN,
  URL_CREDENTIALS_PATTERN,
} from "@bigbud/shared/secretPatterns";

/**
 * Redaction for the provider conformance report (WP-5D). Applied to every string that reaches
 * the JSON or markdown output, on top of the structural rule that results never copy
 * `executablePath`, provider `message`, model output or anything but the fixed test prompts.
 *
 * Removed: absolute and home-relative paths, bearer/basic credentials, API-key and token
 * shapes (OpenAI/Anthropic `sk-`, GitHub `gh?_`/`github_pat_`, Slack `xox?-`, AWS `AKIA`,
 * Google `AIza`), JWTs, long hex/base64 runs, `key=value` pairs with secret-like keys, email
 * addresses, URL credentials and the run's own nonces.
 */
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [CREDENTIAL_SCHEME_PATTERN, "<redacted-credential>"],
  [JWT_PATTERN, "<redacted-token>"],
  [PREFIXED_TOKEN_PATTERN, "<redacted-token>"],
  [SECRET_KEY_VALUE_PATTERN, "$1=<redacted>"],
  [URL_CREDENTIALS_PATTERN, "<scheme>://<redacted>@"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "<email>"],
  [/\bBBCONF-[0-9A-F]{8}\b/gu, "<nonce>"],
  [/\b[0-9a-f]{32,}\b/giu, "<redacted-hex>"],
  [/\b[A-Za-z0-9+/]{40,}={0,2}/gu, "<redacted-base64>"],
  [/(?:~|\$HOME)(?:\/[^\s'"`:;,)]+)+/gu, "<path>"],
  [/\b[A-Za-z]:\\(?:[^\s'"`\\]+\\?)+/gu, "<path>"],
  [/(?<![A-Za-z0-9.<>-])\/(?:[^\s'"`:;,)/]+\/?)+/gu, "<path>"],
];

const MAX_LENGTH = 300;

export function redactText(value: string): string {
  let next = value;
  for (const [pattern, replacement] of RULES) next = next.replace(pattern, replacement);
  return next.length > MAX_LENGTH ? `${next.slice(0, MAX_LENGTH)}…` : next;
}

/** Deep copy with every string redacted. Keys are kept; they are harness-defined. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactDeep(entry)]),
    ) as T;
  return value;
}
