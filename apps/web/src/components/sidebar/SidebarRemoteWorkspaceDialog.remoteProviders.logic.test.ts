import { describe, expect, it } from "vitest";

import {
  REMOTE_HOST_PROVIDERS_UNSUPPORTED,
  remoteHostProviderErrorMessage,
  remoteHostProviderRows,
} from "./SidebarRemoteWorkspaceDialog.remoteProviders.logic";

describe("remote host provider rows", () => {
  it("maps each status to its text and severity tone", () => {
    expect(
      remoteHostProviderRows({
        providers: [
          { provider: "codex", status: "available", version: "codex-cli 0.63.0", message: "ok" },
          { provider: "ohMyPi", status: "available", version: "omp/19.8.9", message: "ok" },
          { provider: "pi", status: "not-installed", message: "missing" },
        ],
      }),
    ).toEqual([
      { provider: "codex", label: "Codex", text: "Installed (codex-cli 0.63.0)", tone: "success" },
      { provider: "ohMyPi", label: "oh-my-pi", text: "Installed (omp/19.8.9)", tone: "success" },
      { provider: "pi", label: "Pi", text: "Not installed on this host", tone: "warning" },
    ]);
    expect(
      remoteHostProviderRows({
        providers: [{ provider: "pi", status: "unavailable", message: "Host trust is required." }],
      }),
    ).toEqual([
      {
        provider: "pi",
        label: "Pi",
        text: "Couldn't check: Host trust is required.",
        tone: "error",
      },
    ]);
  });

  it("explains an older server and keeps other failure text", () => {
    expect(
      remoteHostProviderErrorMessage(
        new Error("Unknown request tag: server.probeRemoteHostProviders"),
      ),
    ).toBe(REMOTE_HOST_PROVIDERS_UNSUPPORTED);
    expect(remoteHostProviderErrorMessage(new Error("Connection lost"))).toBe("Connection lost");
    expect(remoteHostProviderErrorMessage(undefined)).toBe(
      "Failed to check providers on the remote host.",
    );
  });
});
