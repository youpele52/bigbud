import { expect, it } from "vitest";
import {
  isolatedCodexEndpoint,
  isolatedEndpoint,
  makeWorkspaceIsolationSelection,
  matchesIsolationEndpoint,
} from "./WorkspaceIsolationSelection.ts";

const endpoint = "http://127.0.0.1:4455/v1";
const env = { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: endpoint };
const options = { env, platform: "darwin" as const, arch: "arm64" };
it("requires a server-set canonical loopback Responses endpoint on qualified macOS only", () => {
  expect(isolatedCodexEndpoint(env, "darwin", "arm64")).toBe(endpoint);
  expect(isolatedCodexEndpoint(env, "linux", "arm64")).toBeNull();
  expect(isolatedCodexEndpoint(env, "darwin", "x64")).toBe(endpoint);
  expect(isolatedCodexEndpoint(env, "darwin", "ia32")).toBeNull();
  for (const invalid of [
    "",
    endpoint + "/",
    endpoint + "?token=abc",
    endpoint + "#suffix",
    endpoint + "\n",
    " " + endpoint,
    "https://127.0.0.1:4455/v1",
    "http://localhost:4455/v1",
    "http://user@127.0.0.1:4455/v1",
    "http://127.1:4455/v1",
    "http://127.0.0.1:4455/tmp/../v1",
    ...["", "0001", "0", "80", "65536", "99999"].map((port) => `http://127.0.0.1:${port}/v1`),
  ]) {
    expect(
      isolatedCodexEndpoint({ BIGBUD_ISOLATED_CODEX_RESPONSES_URL: invalid }, "darwin", "arm64"),
    ).toBeNull();
  }
  const disabled = makeWorkspaceIsolationSelection({ ...options, env: {} });
  expect(disabled.select("draft", true)).toBe(false);
  expect(disabled.activate("draft")).toBe(false);
});

it("keeps preferences server scoped, expires unused choices and never evicts an activated ID", () => {
  let now = 0;
  const selections = makeWorkspaceIsolationSelection({ ...options, now: () => now });
  expect(selections.activate("draft")).toBe(false);
  expect(selections.select("draft", true)).toBe(true);
  expect(selections.selected("draft")).toBe(true);
  expect(selections.selected("Draft")).toBe(false);
  expect(selections.select(" draft ", true)).toBe(false);
  expect(makeWorkspaceIsolationSelection(options).selected("draft")).toBe(false);
  expect(selections.select("draft", false)).toBe(true);
  expect(selections.selected("draft")).toBe(false);
  selections.select("used", true);
  expect(selections.activate("used")).toBe(true);
  expect(selections.select("used", false)).toBe(false);
  for (let n = 0; n < 255; n++) expect(selections.select(`draft-${n}`, true)).toBe(true);
  expect(selections.select("overflow", true)).toBe(false);
  now = 15 * 60 * 1000;
  expect(selections.activate("draft-0")).toBe(false);
  expect(selections.selected("draft-1")).toBe(false);
  expect(selections.select("overflow", true)).toBe(true);
  expect(selections.selected("used")).toBe(true);
});

it("pins each draft to the explicitly selected provider without exposing a different configured endpoint", () => {
  const selections = makeWorkspaceIsolationSelection({
    ...options,
    env: {
      BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: "http://127.0.0.1:8123",
      BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: endpoint,
    },
  });
  expect(selections.endpoint).toBeNull();
  expect(selections.select("draft", true)).toBe(false);
  expect(selections.select("draft", true, "claudeAgent")).toBe(true);
  expect(selections.select("draft", true, "copilot")).toBe(false);
  expect(selections.activate("draft", "copilot")).toBe(false);
  expect(selections.select("draft", false, "copilot")).toBe(false);
  expect(selections.select("draft", false, "claudeAgent")).toBe(true);
  expect(selections.select("draft", true, "copilot")).toBe(true);
  expect(selections.activate("draft", "copilot")).toBe(true);
  expect(selections.restore("draft", "claudeAgent")).toBe(false);
  expect(selections.providerFor("draft")).toBe("copilot");
});

it("accepts only a canonical loopback origin for private Pi and never a fallback provider", () => {
  const origin = "http://127.0.0.1:8126";
  expect(isolatedEndpoint("pi", { BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: origin })).toBe(origin);
  for (const invalid of [
    `${origin}/v1`,
    `${origin}/`,
    "http://localhost:8126",
    "http://user@127.0.0.1:8126",
    "http://127.1:8126",
    "http://127.0.0.1:0",
  ])
    expect(matchesIsolationEndpoint("pi", invalid)).toBe(false);
  expect(
    isolatedEndpoint("pi", {
      BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: origin,
      BIGBUD_DISABLE_WORKSPACE_ACCESS: "1",
    }),
  ).toBeNull();
  const selections = makeWorkspaceIsolationSelection({
    ...options,
    env: { BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: origin },
  });
  expect(selections.endpointFor("pi")).toBe(origin);
  expect(selections.endpointFor("copilot")).toBeNull();
  expect(selections.select("draft", true, "copilot")).toBe(false);
  expect(selections.select("draft", true, "pi")).toBe(true);
  expect(selections.activate("draft", "pi")).toBe(true);
  expect(selections.restore("draft", "codex")).toBe(false);
  expect(selections.providerFor("draft")).toBe("pi");
  const elsewhere = makeWorkspaceIsolationSelection({
    env: { BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: origin },
    platform: "linux",
    arch: "arm64",
  });
  expect(elsewhere.endpointFor("pi")).toBeNull();
});
