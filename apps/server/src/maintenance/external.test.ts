import { afterEach, expect, it, vi } from "vitest";
import * as Effect from "effect/Effect";
import { programChecks } from "./checks.program.ts";
import { checkExternal, verifyExternal } from "./external.ts";
import { fingerprint, program, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) =>
    path === "/opt/homebrew/bin/gh"
      ? "/opt/homebrew/Cellar/gh/2.0.0/bin/gh"
      : path === "/opt/homebrew/bin/codex"
        ? "/opt/homebrew/Caskroom/codex/1.0.0/bin/codex"
        : path,
}));
vi.mock("../utils/commandPath.ts", () => ({
  resolveCommandPath: (id: string) => (id === "gh" ? "/opt/homebrew/bin/gh" : "/bin/npm"),
}));
afterEach(() => vi.unstubAllGlobals());

it("caches npm advisories by installation and preserves them on failed refresh", async () => {
  const fetcher = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const items = new Map();
  const checkedOffer = vi.fn((id: string, evidence: string, offered: string | null) =>
    Effect.sync(() => {
      items.set(id, { evidence, offered, checked: Date.now() });
    }),
  );
  const proof = {
    observed_version: "1.0.0",
    source: "https://registry.npmjs.org/" as string | null,
    manager_identity: "npm",
    package_id: "@openai/codex",
    evidence_digest: "a",
    installation_id: "id",
    ownership_proof: "npm_global_install_lock_v1",
  };
  let outcome: unknown = {
    kind: "versions",
    data: { candidates: [{ version: "2.0.0", digest: "digest" }] },
  };
  const owner = {
    policy: {
      read: Effect.succeed({ items, policy: { checks: true, intervalDays: 3 } }),
      checkedOffer,
    },
    request: async ({ action }: { action: string }) => ({
      owner_generation: 1,
      outcome:
        action === "discover_npm" ? { kind: "installation_discovered", data: proof } : outcome,
    }),
  } as unknown as Owner;
  const check = async (manual = false) => {
    const row: Installation = {
      program: program("codex", "Codex", { path: "/bin/codex" }),
      evidence: "",
    };
    await checkExternal(owner, row, manual);
    expect(row.external).toBeUndefined();
    expect(row.program.canUpdate).toBe(false);
    return row.program;
  };
  await check();
  expect((await check()).available).toBe("2.0.0");
  expect(fetcher).toHaveBeenCalledTimes(1);
  outcome = { kind: "invalid", data: null };
  expect(await check(true)).toMatchObject({ available: "2.0.0", status: "Check unavailable" });
  fetcher.mockRejectedValueOnce(new Error("offline"));
  expect((await check(true)).available).toBe("2.0.0");
  expect(checkedOffer).toHaveBeenCalledTimes(1);
  proof.evidence_digest = "b";
  expect((await check()).available).toBeNull();
  proof.evidence_digest = "a";
  outcome = { kind: "versions", data: { candidates: [] } };
  expect(await check(true)).toMatchObject({ available: null, status: "Check only" });
  expect(checkedOffer).toHaveBeenCalledTimes(2);
  proof.source = null;
  proof.ownership_proof = "npm_global_install_unknown_v1";
  outcome = { kind: "versions", data: { candidates: [{ version: "3.0.0", digest: "advisory" }] } };
  expect(await check(true)).toMatchObject({
    available: "3.0.0",
    installer: "Global package (unverified)",
    canToggle: false,
  });
  proof.ownership_proof = "npm_global_install_invalid_lock_v1";
  fetcher.mockClear();
  expect(await check(true)).toMatchObject({ status: "Ownership unverified", available: null });
  expect(fetcher).not.toHaveBeenCalled();
});

it("uses only the selected cask feed and never grants execution", async () => {
  const fetcher = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const calls: string[] = [];
  const owner = {
    desktop: { facts: () => ({ online: true }) },
    sql: () => Effect.succeed([]),
    external: new Map(),
    policy: {
      read: Effect.succeed({
        items: new Map(),
        programChecks: new Map([["codex", false]]),
        policy: { checks: false },
      }),
      checkedOffer: () => Effect.void,
    },
    request: async ({ action }: { action: string }) => {
      calls.push(action);
      return {
        owner_generation: 1,
        outcome:
          action === "discover_cask"
            ? {
                kind: "installation_discovered",
                data: {
                  observed_version: "1.0.0",
                  source: "homebrew/cask",
                  manager_identity: "brew",
                  package_id: "codex",
                  evidence_digest: "receipt",
                  installation_id: "cask:codex",
                  ownership_proof: "homebrew_cask_receipt_v1",
                },
              }
            : {
                kind: "versions",
                data: { candidates: [{ version: "2.0.0", digest: "checksum" }] },
              },
      };
    },
  } as unknown as Owner;
  const row: Installation = {
    program: program("codex", "Codex", { path: "/opt/homebrew/bin/codex" }),
    evidence: "",
  };
  const checks = programChecks(owner);
  const state = await Effect.runPromise(owner.policy.read);
  await checks.checkOne(row, state);
  expect(calls).toEqual(["discover_cask", "candidate"]);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "https://formulae.brew.sh/api/cask/codex.json",
    expect.anything(),
  );
  expect(checks.describe(row, state)).toMatchObject({
    canCheck: true,
    checksEnabled: false,
    available: "2.0.0",
    canUpdate: false,
    canToggle: false,
  });
  expect(owner.external.size).toBe(0);
});

it("reconciles Homebrew from fresh ownership and binary health rather than the old cached version", async () => {
  const proof = {
    observed_version: "2.0.0",
    source: "homebrew/core",
    manager_identity: "brew",
    package_id: "gh",
    evidence_digest: "receipt",
    installation_id: "gh",
    ownership_proof: "owned",
  };
  const actions: string[] = [];
  let version = "1.0.0";
  const owner = {
    request: async ({ action }: { action: string }) => {
      actions.push(action);
      return {
        owner_generation: 1,
        outcome:
          action === "discover_homebrew"
            ? { kind: "installation_discovered", data: proof }
            : { kind: "installed", data: { version } },
      };
    },
  } as unknown as Owner;
  const path = "/opt/homebrew/bin/gh";
  const row = {
    program: program("gh", "GitHub CLI", { path, installed: "1.0.0", installer: "Homebrew" }),
    evidence: fingerprint("gh", path, "brew", "gh", "homebrew/core", "owned"),
  };
  expect(await verifyExternal(owner, row, "2.0.0")).toBe(false);
  version = "2.0.0";
  expect(await verifyExternal(owner, row, "2.0.0")).toBe(true);
  proof.manager_identity = "changed";
  expect(await verifyExternal(owner, row, "2.0.0")).toBe(false);
  expect(actions).toEqual([
    "discover_homebrew",
    "verify_formula",
    "discover_homebrew",
    "verify_formula",
    "discover_homebrew",
  ]);
});

it.each([
  ["pnpm", "/fixture/pnpm/global/5"],
  ["bun", "/fixture/.bun/install/global"],
  ["yarn", "/fixture/yarn/global"],
])("probes %s only and never falls back to npm", async (manager, base) => {
  const calls: string[] = [];
  const owner = {
    request: async ({ action, input }: { action: string; input: { manager: string } }) => {
      calls.push(action);
      expect(input.manager).toBe(manager);
      return {
        owner_generation: 1,
        outcome: {
          kind: "ownership_record",
          data: { manager, version: "1.2.3", record_digest: "record" },
        },
      };
    },
  } as unknown as Owner;
  const row: Installation = {
    program: program("codex", "Codex", { path: `${base}/node_modules/@openai/codex/bin/codex.js` }),
    evidence: "",
  };
  await checkExternal(owner, row, true);
  expect(calls).toEqual(["inspect_ownership"]);
  expect(row.program).toMatchObject({
    installed: "1.2.3",
    canUpdate: false,
    canToggle: false,
    status: "Manual update",
  });
  expect(row.external).toBeUndefined();
});
