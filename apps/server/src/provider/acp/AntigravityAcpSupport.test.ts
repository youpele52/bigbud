import { describe, expect, it } from "vitest";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { ACP_AUTHENTICATE_TIMEOUT_DETAIL } from "./AcpSessionRuntime.start.ts";
import {
  ANTIGRAVITY_ELICITATION_METHOD,
  buildAntigravityAcpRuntimeOptions,
  classifyAntigravityStartFailure,
  isAntigravitySignInRequiredError,
} from "./AntigravityAcpSupport.ts";
import {
  buildAntigravityAcpSpawnInput,
  buildAntigravityEnvironment,
  resolveAntigravityCaBundle,
  resolveAntigravityProfileDirectory,
} from "./AntigravityAcpSupport.env.ts";
import {
  antigravityPlatformWarning,
  antigravitySessionMeta,
  classifyAntigravityVersion,
  parseAntigravityVersion,
} from "./AntigravityAcpSupport.version.ts";

const init = (version: string) =>
  ({
    agentInfo: { name: "Antigravity ACP Server", version },
  }) as EffectAcpSchema.InitializeResponse;

const exists = (path: string) => path === "/etc/ssl/certs/ca-certificates.crt";
const onElicitation = () => {
  throw new Error("unused");
};

describe("Antigravity versions (D6)", () => {
  it("parses the CLI, v-prefixed and ACP server forms", () => {
    expect(parseAntigravityVersion("1.6.1")).toEqual([1, 6, 1]);
    expect(parseAntigravityVersion("v1.5.30\n")).toEqual([1, 5, 30]);
    expect(parseAntigravityVersion("agy 1.5.26")).toEqual([1, 5, 26]);
    expect(parseAntigravityVersion("agy_acp_server_1.1.1")).toEqual([1, 1, 1]);
    expect(parseAntigravityVersion("not a version")).toBeUndefined();
  });

  it.each([
    ["1.5.25", "unsupported"],
    ["1.5.26", "outdated"],
    ["1.5.29", "outdated"],
    ["1.5.30", "supported"],
    ["1.6.1", "supported"],
    ["1.6.2", "untested"],
    ["2.0.0", "untested"],
    ["garbage", "unknown"],
  ])("%s is %s", (version, status) => {
    expect(classifyAntigravityVersion(version).status).toBe(status);
  });

  it("names the tested version in the not-yet-tested warning", () => {
    const result = classifyAntigravityVersion("1.7.0");
    expect(result.status === "untested" && result.message).toContain("tested up to 1.6.1");
  });

  it("claims macOS only (D8)", () => {
    expect(antigravityPlatformWarning("darwin")).toBeUndefined();
    expect(antigravityPlatformWarning("linux")).toContain("untested on this platform");
    expect(antigravityPlatformWarning("win32")).toContain("untested on this platform");
  });

  it("names bigbud_orchestration as eager only on supported agents", () => {
    expect(antigravitySessionMeta(init("1.6.1"), ["bigbud_orchestration"])).toEqual({
      antigravity: { eagerMcpServers: ["bigbud_orchestration"] },
    });
    expect(antigravitySessionMeta(init("agy_acp_server_1.1.1"), ["bigbud_orchestration"])).toBe(
      undefined,
    );
    expect(antigravitySessionMeta(init("1.6.1"), [])).toBeUndefined();
  });
});

describe("Antigravity environment (D2)", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/Users/me",
    GEMINI_HOME: "/Users/me/.gemini",
    GEMINI_API_KEY: "k",
    google_api_key: "k",
    GOOGLE_APPLICATION_CREDENTIALS: "/c.json",
    CLOUDSDK_CORE_PROJECT: "p",
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    SSH_CONNECTION: "real",
    BROWSER: "open",
  };

  it("drops inherited Google keys, sets the profile and never mutates the base", () => {
    const snapshot = { ...base };
    const env = buildAntigravityEnvironment({
      profileDirectory: "/state/providers/antigravity/default",
      baseEnv: base,
      platform: "darwin",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/Users/me",
      GEMINI_HOME: "/state/providers/antigravity/default",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
    });
    expect(base).toEqual(snapshot);
  });

  it("does not force file token storage (D3(a))", () => {
    const env = buildAntigravityEnvironment({ profileDirectory: "/p", baseEnv: base });
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
  });

  it("sets SSL_CERT_FILE on Linux only when unset", () => {
    expect(resolveAntigravityCaBundle("linux", {}, exists)).toBe(
      "/etc/ssl/certs/ca-certificates.crt",
    );
    expect(resolveAntigravityCaBundle("linux", { SSL_CERT_FILE: "/x" }, exists)).toBeUndefined();
    expect(resolveAntigravityCaBundle("darwin", {}, exists)).toBeUndefined();
  });

  it("spawns agy acp in the profile with a replaced environment", () => {
    const profile = resolveAntigravityProfileDirectory("/state");
    const spawn = buildAntigravityAcpSpawnInput({
      binaryPath: "",
      profileDirectory: profile,
      cwd: "/work",
      baseEnv: {},
    });
    expect(profile).toBe("/state/providers/antigravity/default");
    expect(spawn.command).toBe("agy");
    expect(spawn.args).toEqual([
      "acp",
      "--gemini-dir",
      profile,
      "--app-data-dir",
      "antigravity-acp",
    ]);
    expect(spawn.envMode).toBe("replace");
    expect(spawn.cwd).toBe("/work");
  });
});

describe("Antigravity runtime options", () => {
  it("wires the Phase 2b options", () => {
    const options = buildAntigravityAcpRuntimeOptions({
      binaryPath: "/bin/agy",
      profileDirectory: "/p",
      cwd: "/work",
      mcpServers: [{ name: "bigbud_orchestration", command: "x", args: [], env: [] }],
      onElicitation,
      baseEnv: {},
    });
    expect(options.authMethodId).toBe("oauth-personal");
    expect(options.authenticateTimeout).toBeDefined();
    expect(options.resumeMethod).toBe("resume");
    expect(options.resumeFailurePolicy).toBe("fail");
    expect(options.captureRawPermissionRequests).toBe(true);
    expect(options.clientInfo.name).toBe("bigbud");
    expect(options.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
      subagents: {},
    });
    expect(Object.keys(options.extRequestHandlers ?? {})).toEqual([ANTIGRAVITY_ELICITATION_METHOD]);
    expect(options.sessionMeta?.(init("1.6.1"))).toEqual({
      antigravity: { eagerMcpServers: ["bigbud_orchestration"] },
    });
    expect(options.spawn.envMode).toBe("replace");
  });

  it("advertises no form elicitation without a handler and no eager servers without MCP", () => {
    const options = buildAntigravityAcpRuntimeOptions({
      binaryPath: "agy",
      profileDirectory: "/p",
      cwd: "/work",
      mcpServers: [],
      baseEnv: {},
    });
    expect(options.clientCapabilities?.elicitation).toBeUndefined();
    expect(options.extRequestHandlers).toBeUndefined();
    expect(options.sessionMeta?.(init("1.6.1"))).toBeUndefined();
  });
});

describe("Antigravity start failures (G4, G8)", () => {
  const request = (code: number, errorMessage: string) =>
    new EffectAcpErrors.AcpRequestError({ code, errorMessage });

  it("detects sign-in required", () => {
    expect(isAntigravitySignInRequiredError(request(-32000, "Authentication required"))).toBe(true);
    expect(
      isAntigravitySignInRequiredError(
        request(-32603, "No browser is available here (this is a remote (SSH) session, …)"),
      ),
    ).toBe(true);
    expect(isAntigravitySignInRequiredError(request(-32603, "Failed to read session x"))).toBe(
      false,
    );
    expect(isAntigravitySignInRequiredError(new Error("Authentication required"))).toBe(false);
  });

  it("classifies resume and timeout failures", () => {
    expect(
      classifyAntigravityStartFailure(request(-32603, "Failed to read session x; retry")),
    ).toBe("unknown-session");
    expect(classifyAntigravityStartFailure(request(-32002, "Session not found: x"))).toBe(
      "unknown-session",
    );
    expect(
      classifyAntigravityStartFailure(
        new EffectAcpErrors.AcpTransportError({
          detail: ACP_AUTHENTICATE_TIMEOUT_DETAIL,
          cause: undefined,
        }),
      ),
    ).toBe("authenticate-timeout");
    expect(classifyAntigravityStartFailure(request(-32602, "bad"))).toBe("other");
  });
});
