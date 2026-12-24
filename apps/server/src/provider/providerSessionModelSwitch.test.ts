import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PROVIDER_KINDS, type ProviderKind } from "@bigbud/contracts";
import { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { PROVIDER_SESSION_MODEL_SWITCH } from "./providerSessionModelSwitch.ts";
import { buildServerProvider } from "./providerSnapshot.ts";

const providerRoot = path.dirname(fileURLToPath(import.meta.url));

/** Production adapter file that declares each provider's capability literal. */
const ADAPTER_CAPABILITY_FILES: Partial<Record<ProviderKind, string>> = {
  antigravity: "Layers/Antigravity/Adapter.ts",
  claudeAgent: "Layers/Claude/Adapter.ts",
  cliProxy: "Layers/CliProxy/Adapter.ts",
  codex: "Layers/Codex/Adapter.session.ts",
  copilot: "Layers/Copilot/Adapter.ts",
  cursor: "Layers/Cursor/Adapter.ts",
  devin: "Layers/Devin/Adapter.ts",
  muse: "Layers/Muse/Adapter.ts",
  opencodeV2: "Layers/OpencodeV2/Adapter.capabilities.ts",
  ohMyPi: "Layers/OhMyPi/Adapter.ts",
  pi: "Layers/Pi/Adapter.ts",
};

const snapshot = (provider: ProviderKind) =>
  buildServerProvider({
    provider,
    enabled: true,
    checkedAt: "2026-11-28T10:00:00.000Z",
    models: [],
    probe: { installed: true, version: "1.0.0", status: "ready", auth: { status: "unknown" } },
  });

describe("provider session model-switch capability", () => {
  it("mirrors every production adapter's declared capability", () => {
    for (const provider of PROVIDER_KINDS) {
      const adapterFile = ADAPTER_CAPABILITY_FILES[provider];
      if (!adapterFile) {
        expect(provider).toBe("opencode");
        expect(PROVIDER_SESSION_MODEL_SWITCH[provider]).toBe("unsupported");
        continue;
      }
      const source = readFileSync(path.join(providerRoot, adapterFile), "utf8");
      const literals = [...source.matchAll(/\bsessionModelSwitch:\s*"([a-z-]+)"/g)].map(
        (match) => match[1],
      );
      expect(literals, provider).toEqual([PROVIDER_SESSION_MODEL_SWITCH[provider]]);
    }
  });

  it("publishes the capability in every built snapshot", () => {
    expect(snapshot("cliProxy").sessionModelSwitch).toBe("unsupported");
    expect(snapshot("copilot").sessionModelSwitch).toBe("restart-session");
    expect(snapshot("opencode").sessionModelSwitch).toBe("unsupported");
    for (const provider of ["antigravity", "claudeAgent", "codex", "opencodeV2", "pi"] as const) {
      expect(snapshot(provider).sessionModelSwitch, provider).toBe("in-session");
    }
  });

  it("round-trips through the contract and accepts snapshots without the field", () => {
    const encoded = Schema.encodeSync(ServerProvider)(snapshot("cliProxy"));
    expect(encoded).toMatchObject({ sessionModelSwitch: "unsupported" });
    expect(Schema.decodeUnknownSync(ServerProvider)(encoded).sessionModelSwitch).toBe(
      "unsupported",
    );

    const { sessionModelSwitch: _omitted, ...legacy } = encoded;
    expect(Schema.decodeUnknownSync(ServerProvider)(legacy).sessionModelSwitch).toBeUndefined();
    expect(() =>
      Schema.decodeUnknownSync(ServerProvider)({ ...encoded, sessionModelSwitch: "sometimes" }),
    ).toThrow();
  });
});
