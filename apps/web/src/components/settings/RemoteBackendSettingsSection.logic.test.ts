import { describe, expect, it } from "vitest";

import type { RemoteBackendDetails } from "@bigbud/contracts/server/remoteBackendManagement.ts";
import type { RemoteBackendRelayProfile } from "@bigbud/contracts/server/remoteBackendRelay.ts";

import type { RemoteAgentHost } from "./RemoteAgentManagementSection.logic";
import {
  buildRemoteBackendRows,
  REMOTE_BACKEND_CONNECT_TO_MANAGE,
  REMOTE_BACKEND_CONNECT_TO_SET_UP,
  remoteBackendRowView,
} from "./RemoteBackendSettingsSection.logic";

const host = (target: string, overrides: Partial<RemoteAgentHost> = {}): RemoteAgentHost => ({
  target,
  hostName: "vps",
  hostLabel: target,
  transport: "agent",
  projects: [],
  connected: true,
  hasConnectedOverSsh: true,
  agentVersion: null,
  ...overrides,
});
const profile = (profileId: string, label: string) =>
  ({ profileId, label }) as unknown as RemoteBackendRelayProfile;

const AGENT = "ssh:host=vps.example&user=deploy&transport=agent";

describe("remote backend rows", () => {
  it("matches installed profiles to hosts and lists unmatched profiles last", () => {
    const rows = buildRemoteBackendRows(
      [host(AGENT), host("ssh:host=other&transport=agent")],
      [profile("rb-1", "deploy@vps.example"), profile("rb-2", "orphan@box")],
    );
    expect(rows.map((row) => [row.key, row.profile?.profileId ?? null])).toEqual([
      [AGENT, "rb-1"],
      ["ssh:host=other&transport=agent", null],
      ["rb-2", "rb-2"],
    ]);
    expect(rows[2]!.host).toBeNull();
  });

  it("offers Install on a connected host and Open once installed", () => {
    const [notInstalled] = buildRemoteBackendRows([host(AGENT)], []);
    expect(remoteBackendRowView(notInstalled!, undefined)).toEqual({
      kind: "install",
      status: "Not installed",
      connected: true,
      disabledReason: null,
    });
    const [installed] = buildRemoteBackendRows(
      [host(AGENT)],
      [profile("rb-1", "deploy@vps.example")],
    );
    expect(remoteBackendRowView(installed!, "enabled")).toEqual({
      kind: "installed",
      status: "Installed · starts when the server boots",
      connected: true,
      disabledReason: null,
    });
    expect(remoteBackendRowView(installed!, undefined).status).toBe("Installed");
  });

  it("disables a disconnected host with Connect to set up or Connect to manage", () => {
    const offline = host(AGENT, { connected: false });
    const [notInstalled] = buildRemoteBackendRows([offline], []);
    expect(remoteBackendRowView(notInstalled!, undefined).disabledReason).toBe(
      REMOTE_BACKEND_CONNECT_TO_SET_UP,
    );
    const [installed] = buildRemoteBackendRows([offline], [profile("rb-1", "deploy@vps.example")]);
    expect(remoteBackendRowView(installed!, undefined).disabledReason).toBe(
      REMOTE_BACKEND_CONNECT_TO_MANAGE,
    );
  });

  it("matches by host and port from the details and shows version, state and boot", () => {
    const details = (profileId: string, port?: string): RemoteBackendDetails => ({
      profileId,
      label: "deploy@vps.example",
      executionTargetId: AGENT,
      host: { host: "vps.example", user: "deploy", ...(port ? { port } : {}) },
      version: "0.4.1",
      bootEnabled: profileId === "rb-1",
      installedAt: "2026-11-17T00:00:00.000Z",
      runState: profileId === "rb-1" ? "running" : "stopped",
      checkedAt: "2026-11-27T00:00:00.000Z",
    });
    const onPort = "ssh:host=vps.example&user=deploy&port=2222&transport=agent";
    const rows = buildRemoteBackendRows(
      [host(AGENT), host(onPort)],
      // Both profiles carry the same user@host label; only the details tell them apart.
      [profile("rb-2", "deploy@vps.example"), profile("rb-1", "deploy@vps.example")],
      [details("rb-1"), details("rb-2", "2222")],
    );
    expect(rows.map((row) => [row.key, row.profile?.profileId])).toEqual([
      [AGENT, "rb-1"],
      [onPort, "rb-2"],
    ]);
    expect(remoteBackendRowView(rows[0]!, undefined).status).toBe(
      "v0.4.1 · Running · Starts when the server boots",
    );
    expect(remoteBackendRowView(rows[1]!, undefined).status).toBe(
      "v0.4.1 · Stopped · Doesn't start at boot",
    );
  });
});
