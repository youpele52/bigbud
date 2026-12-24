import { describe, expect, it } from "vitest";

import {
  buildCursorAcpSpawnInput,
  cursorAcpHostOptions,
  GROK_BUILD_AUTHENTICATE_TIMEOUT,
} from "./CursorAcpSupport.ts";

describe("buildCursorAcpSpawnInput", () => {
  it("uses the agent binary and documented trust/acp arguments by default", () => {
    expect(buildCursorAcpSpawnInput(undefined, "/workspace/project")).toEqual({
      command: "agent",
      args: ["--trust", "acp"],
      cwd: "/workspace/project",
    });
  });

  it("uses a configured Cursor binary", () => {
    expect(
      buildCursorAcpSpawnInput(
        { binaryPath: "/opt/cursor-agent", apiEndpoint: "" },
        "/workspace/project",
      ),
    ).toEqual({
      command: "/opt/cursor-agent",
      args: ["--trust", "acp"],
      cwd: "/workspace/project",
    });
  });

  it("omits an empty endpoint", () => {
    expect(
      buildCursorAcpSpawnInput({ binaryPath: "agent", apiEndpoint: "   " }, "/workspace/project")
        .args,
    ).toEqual(["--trust", "acp"]);
  });

  it("places the endpoint and trust option before the acp subcommand", () => {
    expect(
      buildCursorAcpSpawnInput(
        { binaryPath: "agent-custom", apiEndpoint: "https://cursor.example.test" },
        "/workspace/project",
      ),
    ).toEqual({
      command: "agent-custom",
      args: ["-e", "https://cursor.example.test", "--trust", "acp"],
      cwd: "/workspace/project",
    });
  });
});

describe("buildCursorAcpSpawnInput for Grok Build", () => {
  it("launches the documented ACP subcommand without auto-update", () => {
    expect(
      buildCursorAcpSpawnInput(
        { binaryPath: "grok", apiEndpoint: "" },
        "/workspace/project",
        "grok-unified",
      ),
    ).toEqual({
      command: "grok",
      args: ["--no-auto-update", "agent", "stdio"],
      cwd: "/workspace/project",
    });
  });

  it("never passes the legacy endpoint flag, which Grok rejects", () => {
    expect(
      buildCursorAcpSpawnInput(
        { binaryPath: "agent", apiEndpoint: "https://cursor.example.test" },
        "/workspace/project",
        "grok-unified",
      ).args,
    ).toEqual(["--no-auto-update", "agent", "stdio"]);
  });
});

describe("cursorAcpHostOptions", () => {
  it("prefers cursor_login and keeps the fresh-session resume fallback for the legacy CLI", () => {
    expect(cursorAcpHostOptions("legacy-cursor")).toEqual({ authMethodId: "cursor_login" });
  });

  it("prefers grok.com, bounds authenticate and fails a lost resume for Grok Build", () => {
    expect(cursorAcpHostOptions("grok-unified")).toEqual({
      authMethodId: "grok.com",
      authenticateTimeout: GROK_BUILD_AUTHENTICATE_TIMEOUT,
      resumeFailurePolicy: "fail",
    });
  });
});
