import { Effect, Ref } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it, vi } from "vitest";

import type { AntigravitySettings } from "@bigbud/contracts";

import {
  checkAntigravityProviderStatus,
  INITIAL_ANTIGRAVITY_PROVIDER_STATE,
  type AntigravityProviderCheckDeps,
} from "./Provider.ts";
import { buildAntigravityCatalog, EMPTY_ANTIGRAVITY_CATALOG } from "./Provider.models.ts";
import { probeAntigravityCli } from "./Provider.probe.ts";
import type { AntigravityProbeResult } from "./Provider.probe.ts";

const SETTINGS: AntigravitySettings = { enabled: true, binaryPath: "agy" };
const model = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "gemini-helium",
  options: [{ value: "gemini-helium", name: "Gemini Helium" }],
} as EffectAcpSchema.SessionConfigOption;
const CATALOG = buildAntigravityCatalog([model]);

function setup(probe: AntigravityProbeResult, discover: AntigravityProviderCheckDeps["discover"]) {
  return Effect.gen(function* () {
    const stateRef = yield* Ref.make(INITIAL_ANTIGRAVITY_PROVIDER_STATE);
    const deps: AntigravityProviderCheckDeps = {
      stateRef,
      probe: vi.fn(() => Effect.succeed(probe)),
      discover: vi.fn(discover),
      platform: "darwin",
    };
    return { stateRef, deps };
  });
}

const ok = (version: string): AntigravityProbeResult => ({ _tag: "ok", versionOutput: version });

describe("checkAntigravityProviderStatus", () => {
  it("spawns nothing when disabled", async () => {
    const { deps } = await Effect.runPromise(setup(ok("1.6.1"), () => Effect.succeed(CATALOG)));
    const snapshot = await Effect.runPromise(
      checkAntigravityProviderStatus({ ...SETTINGS, enabled: false }, deps),
    );
    expect(snapshot.status).toBe("disabled");
    expect(deps.probe).not.toHaveBeenCalled();
    expect(deps.discover).not.toHaveBeenCalled();
  });

  it.each([
    [{ _tag: "missing" } as const, "not installed or not on PATH"],
    [{ _tag: "not-cli", versionOutput: "1.104.0" } as const, "not the Antigravity CLI"],
    [{ _tag: "timeout", step: "acp-help" } as const, "timed out"],
    [{ _tag: "failed", step: "version", detail: "boom" } as const, "boom"],
    [ok("1.5.20"), "too old"],
  ])("reports %o distinctly without discovery", async (probe, message) => {
    const { deps } = await Effect.runPromise(setup(probe, () => Effect.succeed(CATALOG)));
    const snapshot = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(snapshot.status).toBe("error");
    expect(snapshot.message).toContain(message);
    expect(deps.discover).not.toHaveBeenCalled();
  });

  it("discovers once, then the periodic check reruns only the probe", async () => {
    const { deps, stateRef } = await Effect.runPromise(
      setup(ok("1.6.1"), () => Effect.succeed(CATALOG)),
    );
    const first = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(first.status).toBe("ready");
    expect(first.models.map((entry) => entry.slug)).toEqual(["gemini-helium"]);
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(deps.discover).toHaveBeenCalledTimes(1);
    await Effect.runPromise(
      Ref.update(stateRef, (state) => ({ ...state, discoveryRequested: true })),
    );
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(deps.discover).toHaveBeenCalledTimes(2);
    expect(deps.probe).toHaveBeenCalledTimes(3);
  });

  it("keeps the last catalog when discovery fails", async () => {
    let fail = false;
    const { deps, stateRef } = await Effect.runPromise(
      setup(ok("1.6.1"), () => (fail ? Effect.fail("boom") : Effect.succeed(CATALOG))),
    );
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    fail = true;
    await Effect.runPromise(
      Ref.update(stateRef, (state) => ({ ...state, discoveryRequested: true })),
    );
    const snapshot = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(snapshot.status).toBe("warning");
    expect(snapshot.message).toContain("discovery failed");
    expect(snapshot.models.map((entry) => entry.slug)).toEqual(["gemini-helium"]);
  });

  it("does not rediscover periodically after a failure with no catalog", async () => {
    const { deps, stateRef } = await Effect.runPromise(
      setup(ok("1.6.1"), () => Effect.fail("boom")),
    );
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect((await Effect.runPromise(Ref.get(stateRef))).hasCatalog).toBe(false);
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(deps.discover).toHaveBeenCalledTimes(1);
    // Only a settings change or a manual refresh retries.
    await Effect.runPromise(
      checkAntigravityProviderStatus({ ...SETTINGS, binaryPath: "/opt/agy" }, deps),
    );
    expect(deps.discover).toHaveBeenCalledTimes(2);
    await Effect.runPromise(
      Ref.update(stateRef, (state) => ({ ...state, discoveryRequested: true })),
    );
    await Effect.runPromise(
      checkAntigravityProviderStatus({ ...SETTINGS, binaryPath: "/opt/agy" }, deps),
    );
    expect(deps.discover).toHaveBeenCalledTimes(3);
  });

  it("marks sign-in required unauthenticated and does not retry automatically", async () => {
    const { deps } = await Effect.runPromise(
      setup(ok("1.6.1"), () =>
        Effect.fail(
          new EffectAcpErrors.AcpRequestError({
            code: -32000,
            errorMessage: "Authentication required",
          }),
        ),
      ),
    );
    const snapshot = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(snapshot.auth.status).toBe("unauthenticated");
    expect(snapshot.status).toBe("error");
    expect(snapshot.message).toContain("agy login");
    expect(snapshot.failure?.reason).toBe("authentication-required");
    await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(deps.discover).toHaveBeenCalledTimes(1);
  });

  it("warns in the 1.5.26–1.5.29 range, above the tested version and off macOS", async () => {
    const { deps } = await Effect.runPromise(setup(ok("1.5.27"), () => Effect.succeed(CATALOG)));
    const outdated = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(outdated.status).toBe("warning");
    expect(outdated.version).toBe("1.5.27");
    const newer = await Effect.runPromise(setup(ok("1.7.0"), () => Effect.succeed(CATALOG)));
    const untested = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, newer.deps));
    expect(untested.message).toContain("not yet tested");
    const linux = await Effect.runPromise(setup(ok("1.6.1"), () => Effect.succeed(CATALOG)));
    const offPlatform = await Effect.runPromise(
      checkAntigravityProviderStatus(SETTINGS, { ...linux.deps, platform: "linux" }),
    );
    expect(offPlatform.message).toContain("untested on this platform");
  });

  it("warns when no models are known yet", async () => {
    const { deps } = await Effect.runPromise(
      setup(ok("1.6.1"), () => Effect.succeed(EMPTY_ANTIGRAVITY_CATALOG)),
    );
    const snapshot = await Effect.runPromise(checkAntigravityProviderStatus(SETTINGS, deps));
    expect(snapshot.status).toBe("warning");
  });
});

describe("probeAntigravityCli", () => {
  const runner = (outputs: Record<string, { stdout: string; code: number } | "missing">) =>
    vi.fn((_binary: string, args: ReadonlyArray<string>) => {
      const output = outputs[args.join(" ")];
      if (output === "missing") {
        return Effect.fail(Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" }));
      }
      return Effect.succeed({ stdout: output?.stdout ?? "", stderr: "", code: output?.code ?? 1 });
    });

  it("accepts the CLI and opens no session", async () => {
    const run = runner({
      "--version": { stdout: "1.6.1\n", code: 0 },
      "acp --help": { stdout: "Usage: agy acp [flags]\n  --gemini-dir string", code: 0 },
    });
    expect(await Effect.runPromise(probeAntigravityCli("agy", run))).toEqual({
      _tag: "ok",
      versionOutput: "1.6.1",
    });
    expect(run.mock.calls.map((call) => call[1].join(" "))).toEqual(["--version", "acp --help"]);
  });

  it("detects the IDE launcher and a missing binary", async () => {
    const ide = runner({
      "--version": { stdout: "1.104.0\nabc123\narm64", code: 0 },
      "acp --help": { stdout: "Usage: antigravity [options][paths...]", code: 0 },
    });
    expect((await Effect.runPromise(probeAntigravityCli("agy", ide)))._tag).toBe("not-cli");
    const missing = runner({ "--version": "missing" });
    expect((await Effect.runPromise(probeAntigravityCli("agy", missing)))._tag).toBe("missing");
  });
});
