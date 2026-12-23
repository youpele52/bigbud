import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER_SETTINGS, ServerSettings } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";

describe("terminal lifecycle settings", () => {
  it("keeps terminals stopping at quit unless the user opts in", () => {
    expect(DEFAULT_SERVER_SETTINGS.terminalsKeepRunningAfterQuit).toBe(false);
    expect(Schema.decodeUnknownSync(ServerSettings)({}).terminalsKeepRunningAfterQuit).toBe(false);
    expect(
      Schema.decodeUnknownSync(ServerSettings)({ terminalsKeepRunningAfterQuit: true })
        .terminalsKeepRunningAfterQuit,
    ).toBe(true);
  });

  it("patches the server-owned switch and rejects non-boolean values", () => {
    const decode = Schema.decodeUnknownSync(ServerSettingsPatch);
    expect(decode({ terminalsKeepRunningAfterQuit: true })).toEqual({
      terminalsKeepRunningAfterQuit: true,
    });
    expect(decode({})).toEqual({});
    expect(() => decode({ terminalsKeepRunningAfterQuit: "yes" })).toThrow();
  });
});

const direct = "ssh:host=linux&user=test&auth=ssh-key&transport=direct-ssh";
const decode = Schema.decodeUnknownSync(ServerSettingsPatch);

describe("terminal helper opt-in", () => {
  it("keeps old settings disabled and preserves exact account and key identities", () => {
    expect(DEFAULT_SERVER_SETTINGS.terminalHelperTargets).toEqual([]);
    expect(decode({})).toEqual({});
    const terminalHelperTargets = [
      direct,
      `${direct}&keyPath=%2Fhome%2Ftest%2F.ssh%2Fid_test`,
      "ssh:host=linux&user=other&port=2222&auth=password&transport=direct-ssh",
      "ssh:host=alias&transport=direct-ssh",
      "ssh:host=2001%3Adb8%3A%3A1&transport=direct-ssh",
    ];
    expect(decode({ terminalHelperTargets })).toEqual({ terminalHelperTargets });
    const settings = Schema.decodeUnknownSync(ServerSettings)({ terminalHelperTargets });
    expect(Schema.encodeSync(ServerSettings)(settings).terminalHelperTargets).toEqual(
      terminalHelperTargets,
    );
    expect(decode({ terminalHelperTargets: [] })).toEqual({ terminalHelperTargets: [] });
  });

  it("rejects unsafe, ambiguous, duplicate or unbounded choices", () => {
    for (const target of [
      "local",
      "ssh:alias",
      "ssh:host=linux",
      "ssh:host=linux&transport=agent",
      "ssh:transport=direct-ssh",
      "ssh:host=a%40b&transport=direct-ssh",
      `${direct}&password=secret`,
      `${direct}&token=secret`,
      `${direct}&host=another`,
      `${direct}&transport=agent`,
      `${direct}&port=0`,
      `${direct}&port=65536`,
      `${direct}&keyPath=-----BEGIN+PRIVATE+KEY-----`,
      `${direct}&keyPath=%2Fkey%0A`,
      `ssh:host=${"x".repeat(256)}&transport=direct-ssh`,
    ])
      expect(() => decode({ terminalHelperTargets: [target] })).toThrow();
    expect(() => decode({ terminalHelperTargets: [direct, direct] })).toThrow();
    const many = Array.from({ length: 65 }, (_, i) => `ssh:host=h${i}&transport=direct-ssh`);
    expect(() => decode({ terminalHelperTargets: many })).toThrow();
    expect(decode({ terminalHelperTargets: many.slice(1) }).terminalHelperTargets).toHaveLength(64);
  });
});
