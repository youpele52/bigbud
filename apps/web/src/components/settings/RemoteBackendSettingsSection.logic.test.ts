import { describe, expect, it } from "vitest";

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
});
