/**
 * Shared token and header patterns for every redaction path in bigbud.
 *
 * Each consumer applies its own subset in its own order, so behaviour stays exactly as it was
 * when the patterns lived beside their callers. Patterns carry the `g` flag for `replace`; use
 * `String.prototype.search` (which ignores `lastIndex`) to test them.
 */

// Display redaction (`toBoundedRedactedText` in `providerRuntime.ts`).

/** Any `http(s)` URL. */
export const HTTP_URL_PATTERN = /https?:\/\/[^\s)\]}>,]+/giu;
/** Stripe-style `sk_`/`pk_`/`rk_` keys. */
export const UNDERSCORE_KEY_PATTERN = /\b(?:sk|pk|rk)_[a-z0-9_-]{8,}\b/giu;
/** `Bearer <value>`. */
export const BEARER_VALUE_PATTERN = /\bbearer\s+[^\s,;]+/giu;
/** `token|api_key|secret|password` followed by `:` or `=` and a value. */
export const SECRET_LABEL_VALUE_PATTERN =
  /\b(?:token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+/giu;

// Conformance report redaction (`apps/server/scripts/providerConformance/redact.ts`).

/** `Bearer`/`Basic`/`token` followed by a credential-shaped run. */
export const CREDENTIAL_SCHEME_PATTERN = /\b(?:Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/giu;
/** JWT-shaped `eyJ….….…`. */
export const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/gu;
/** Prefixed API tokens: OpenAI/Anthropic, GitHub, Slack, AWS, Google. */
export const PREFIXED_TOKEN_PATTERN =
  /\b(?:sk-(?:ant-|proj-)?|gh[pousr]_|github_pat_|xox[abposr]-|AKIA|AIza)[A-Za-z0-9_-]{8,}/gu;
/** `name=value`/`name: value` whose name looks secret; `$1` is the name. */
export const SECRET_KEY_VALUE_PATTERN =
  /\b([A-Za-z_]*(?:secret|token|password|passwd|api[_-]?key|auth|cookie|session)[A-Za-z_]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;]+)/giu;
/** `scheme://user:pass@` in any URL scheme. */
export const URL_CREDENTIALS_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/giu;

// Terminal command redaction (`terminalCommandRedaction.ts`).

/** `sk-`, GitHub `ghp_`/`gho_`/`ghs_`/`github_pat_`, GitLab `glpat-` and Slack tokens. */
export const TERMINAL_PREFIXED_TOKEN_PATTERN =
  /\b(?:sk-|ghp_|gho_|ghs_|github_pat_|glpat-|xox[abprs]-)[A-Za-z0-9_-]{8,}/gu;
/** AWS access key ids. */
export const AWS_ACCESS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/gu;
/** Google API keys. */
export const GOOGLE_API_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{8,}/gu;

const AUTH_HEADER_NAME = String.raw`(?:Proxy-)?Authorization|X-[A-Za-z0-9-]*(?:Api-?Key|Token|Auth|Secret)[A-Za-z0-9-]*|Api-Key`;

/** A quoted `Authorization:`/`X-Api-Key:`-style header; `$1` quote, `$2` name and colon. */
export const QUOTED_AUTH_HEADER_PATTERN = new RegExp(
  String.raw`(["'])((?:${AUTH_HEADER_NAME})\s*:\s*)[^"'\s][^"'\n]*\1`,
  "giu",
);
/** An unquoted header value; `$1` is the name and colon. */
export const AUTH_HEADER_PATTERN = new RegExp(
  String.raw`\b((?:${AUTH_HEADER_NAME})\s*:\s*)(?!\[redacted\])[^\s"']+`,
  "giu",
);
