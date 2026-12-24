import { describe, expect, it } from "vitest";

import {
  AUTH_HEADER_PATTERN,
  AWS_ACCESS_KEY_PATTERN,
  BEARER_VALUE_PATTERN,
  CREDENTIAL_SCHEME_PATTERN,
  GOOGLE_API_KEY_PATTERN,
  HTTP_URL_PATTERN,
  JWT_PATTERN,
  PREFIXED_TOKEN_PATTERN,
  QUOTED_AUTH_HEADER_PATTERN,
  SECRET_KEY_VALUE_PATTERN,
  SECRET_LABEL_VALUE_PATTERN,
  TERMINAL_PREFIXED_TOKEN_PATTERN,
  UNDERSCORE_KEY_PATTERN,
  URL_CREDENTIALS_PATTERN,
} from "./secretPatterns";

describe("secretPatterns", () => {
  it.each([
    ["http url", HTTP_URL_PATTERN, "see https://example.com/a", "https://example.com/a"],
    ["underscore key", UNDERSCORE_KEY_PATTERN, "key sk_live_12345678", "sk_live_12345678"],
    ["bearer", BEARER_VALUE_PATTERN, "bearer abc, next", "bearer abc"],
    ["secret label", SECRET_LABEL_VALUE_PATTERN, "api_key: abc;", "api_key: abc"],
    ["credential", CREDENTIAL_SCHEME_PATTERN, "Basic dXNlcjpwYXNz", "Basic dXNlcjpwYXNz"],
    ["jwt", JWT_PATTERN, "eyJhbGciOiJI.eyJzdWIiOiIx.sig", "eyJhbGciOiJI.eyJzdWIiOiIx.sig"],
    ["prefixed", PREFIXED_TOKEN_PATTERN, "sk-ant-abcdefgh1", "sk-ant-abcdefgh1"],
    ["key value", SECRET_KEY_VALUE_PATTERN, "MY_TOKEN='a b'", "MY_TOKEN='a b'"],
    ["url credentials", URL_CREDENTIALS_PATTERN, "ftp://me:pw@host", "ftp://me:pw@"],
    ["terminal prefixed", TERMINAL_PREFIXED_TOKEN_PATTERN, "glpat-abcdefgh12", "glpat-abcdefgh12"],
    ["aws", AWS_ACCESS_KEY_PATTERN, "AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"],
    ["google", GOOGLE_API_KEY_PATTERN, "AIzaSyA-abcdefgh", "AIzaSyA-abcdefgh"],
    ["quoted header", QUOTED_AUTH_HEADER_PATTERN, `-H "X-Api-Key: a b"`, `"X-Api-Key: a b"`],
    ["header", AUTH_HEADER_PATTERN, "Authorization:abc", "Authorization:abc"],
  ])("%s matches its token shape", (_name, pattern, text, expected) => {
    expect(text.match(pattern)).toEqual([expected]);
  });

  it.each([
    ["aws key with lowercase", AWS_ACCESS_KEY_PATTERN, "AKIAabcdefghijklmnop"],
    ["short underscore key", UNDERSCORE_KEY_PATTERN, "sk_short"],
    ["header without value", AUTH_HEADER_PATTERN, "Authorization: "],
  ])("%s does not match", (_name, pattern, text) => {
    expect(text.search(pattern)).toBe(-1);
  });

  it("stays stateless across repeated searches", () => {
    const text = "ghp_abcdefghijkl";
    expect(text.search(TERMINAL_PREFIXED_TOKEN_PATTERN)).toBe(0);
    expect(text.search(TERMINAL_PREFIXED_TOKEN_PATTERN)).toBe(0);
  });
});
