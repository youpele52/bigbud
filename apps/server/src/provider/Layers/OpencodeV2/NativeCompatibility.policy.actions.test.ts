import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { knownV2BootstrapCompatibility } from "./Orchestration.compatibility.ts";
import {
  V2_N5_BOOTSTRAP_COMPATIBILITY,
  V2_N5_COMPATIBILITY_DIGEST,
  V2_N7_BOOTSTRAP_COMPATIBILITY,
  V2_N7_COMPATIBILITY_DIGEST,
} from "./Orchestration.compatibility.legacy.ts";
import {
  V2_NATIVE_EXPERIMENTAL_POLICY_ACTIONS,
  V2_NATIVE_POLICY_ACTIONS,
  V2_NATIVE_RECOGNIZED_POLICY_ACTIONS,
} from "./NativeCompatibility.policy.actions.ts";
import { validateV2ConfigControls } from "./NativeCompatibility.sources.controls.ts";
import { assertV2CanonicalNativeApi, v2ContractIssue } from "./NativeCompatibility.api.ts";
import { V2SharedServiceError } from "./SharedService.errors.ts";
import { v2CanonicalApiFixture } from "./NativeCompatibility.api.fixture.ts";
import { schemaObject } from "./SharedService.schema.ts";
import {
  assertV2RawPolicyProjection,
  assertV2RequiredToolPolicies,
  v2NativePolicyDecision,
  v2NativePolicyStatements,
  v2ObservedToolRequiresApproval,
} from "./PluginSetup.policy.native.ts";
import { inspectV2PluginControls } from "./PluginSetup.policy.ts";

it.each([
  [V2_N5_BOOTSTRAP_COMPATIBILITY, V2_N5_COMPATIBILITY_DIGEST],
  [V2_N7_BOOTSTRAP_COMPATIBILITY, V2_N7_COMPATIBILITY_DIGEST],
])(
  "retains the exact prior descriptor without rewriting signed bootstrap evidence",
  (descriptor, digest) => {
    expect(createHash("sha256").update(JSON.stringify(descriptor)).digest("hex")).toBe(digest);
    expect(knownV2BootstrapCompatibility(descriptor, digest)).toBe(descriptor);
  },
);

it.each(V2_NATIVE_POLICY_ACTIONS)("preserves ordered allow/deny semantics for %s", (action) => {
  const deny = { action, resource: "*", effect: "deny" as const };
  const allow = { action, resource: "required", effect: "allow" as const };
  expect(() => validateV2ConfigControls({ policies: [deny, allow] })).not.toThrow();
  expect(
    v2NativePolicyDecision(
      v2NativePolicyStatements([{ policies: [deny, allow] }]),
      action,
      "required",
    ),
  ).toBe("allow");
  expect(
    v2NativePolicyDecision(
      v2NativePolicyStatements([{ policies: [deny] }, { policies: [allow] }]),
      action,
      "required",
    ),
  ).toBe("deny");
  expect(() =>
    assertV2RawPolicyProjection({ policies: [deny, allow] }, { policies: [deny, allow] }),
  ).not.toThrow();
  expect(() =>
    assertV2RawPolicyProjection({ policies: [deny, allow] }, { policies: [allow, deny] }),
  ).toThrow();
});

it("accepts additive native policy actions without changing the consumed digest", () => {
  const contract = v2CanonicalApiFixture();
  const policies = schemaObject(
    contract.components.schemas["Config.InfoEncoded"]!.properties.policies,
  );
  const action = schemaObject(schemaObject(schemaObject(policies.items).properties).action);
  action.enum = [...V2_NATIVE_POLICY_ACTIONS];
  const digest = assertV2CanonicalNativeApi(contract, "2.2.6");
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  // Native 2.4.4+ advertises experimental actions; a future one is equally additive.
  action.enum = [...V2_NATIVE_RECOGNIZED_POLICY_ACTIONS, "future.use"];
  expect(assertV2CanonicalNativeApi(contract, "2.6.6")).toBe(digest);
  action.enum = ["provider.use", "tool.use", "integration.use"]; // 2.0.x subset
  expect(assertV2CanonicalNativeApi(contract, "2.0.26")).toBe(digest);
  action.enum = V2_NATIVE_POLICY_ACTIONS.filter((value) => value !== "tool.use");
  expect(() => assertV2CanonicalNativeApi(contract, "2.2.6")).toThrow(
    "incompatible (Missing consumed policy action)",
  );
});

it("keeps unknown actions present in observed config fail-closed", () => {
  expect(() =>
    validateV2ConfigControls({
      policies: [{ action: "future.use", resource: "*", effect: "deny" }],
    }),
  ).toThrow();
  for (const action of V2_NATIVE_EXPERIMENTAL_POLICY_ACTIONS)
    expect(() =>
      validateV2ConfigControls({ policies: [{ action, resource: "*", effect: "deny" }] }),
    ).not.toThrow();
});

const tool = "bigbud_thread_v1_list_threads";
const auto = (effect: "allow" | "deny", resource: string) => ({
  action: "experimental.tool.auto" as const,
  resource,
  effect,
});

it.each(["*", "bigbud_thread_v1_*", `${tool}:*`, `${tool}:private/*`])(
  "routes %s to approval instead of blocking tool registration",
  (resource) => {
    const docs = [{ policies: [auto("deny", resource)] }];
    expect(() => assertV2RequiredToolPolicies(docs, [tool])).not.toThrow();
    expect(v2ObservedToolRequiresApproval(v2NativePolicyStatements(docs), tool)).toBe(true);
  },
);

it("uses native document and statement precedence without assuming a callback resource", () => {
  const deny = auto("deny", "*");
  const allow = auto("allow", `${tool}:*`);
  const decide = (...policies: ReturnType<typeof auto>[]) =>
    v2ObservedToolRequiresApproval(policies, tool);
  expect(decide(deny, allow)).toBe(false);
  expect(decide(allow, deny)).toBe(true);
  expect(decide(deny, auto("allow", `${tool}:public`))).toBe(true);
  expect(decide(auto("deny", `${tool}:private`), auto("allow", `${tool}:private`))).toBe(false);
  expect(decide(auto("deny", "bigbud_write:*"), auto("deny", "bb2_other_list_threads:*"))).toBe(
    false,
  );
  expect(
    v2ObservedToolRequiresApproval(
      v2NativePolicyStatements([{ policies: [allow] }, { policies: [deny] }]),
      tool,
    ),
  ).toBe(false);
});

it("an allow differing only in case or slashes cancels a deny exactly when native would", () => {
  const deny = auto("deny", `${tool}:Private\\*`);
  const allow = auto("allow", `${tool.toUpperCase()}:private/*`);
  // Native Windows matching folds case and slashes, so both statements match the same resources.
  expect(v2ObservedToolRequiresApproval([deny, allow], tool, true)).toBe(false);
  expect(v2ObservedToolRequiresApproval([allow, deny], tool, true)).toBe(true);
  // Case-sensitive elsewhere: the upper-case allow neither matches the tool nor cancels the deny.
  expect(v2ObservedToolRequiresApproval([deny, allow], tool, false)).toBe(true);
  expect(
    v2ObservedToolRequiresApproval([deny, auto("allow", `${tool}:private/*`)], tool, false),
  ).toBe(true);
  expect(
    v2ObservedToolRequiresApproval([deny, auto("allow", `${tool}:Private/*`)], tool, false),
  ).toBe(false);
});

it("never echoes unbounded checker text in the contract diagnostic", () => {
  const contract = v2CanonicalApiFixture();
  const policies = schemaObject(
    contract.components.schemas["Config.InfoEncoded"]!.properties.policies,
  );
  const action = schemaObject(schemaObject(schemaObject(policies.items).properties).action);
  action.enum = "not-an-array" as unknown as string[];
  expect(() => assertV2CanonicalNativeApi(contract, "2.6.6")).toThrow(
    "incompatible (Missing consumed policy action)",
  );
  expect(v2ContractIssue(new Error("Missing required location projection."))).toBe(
    "Missing required location projection",
  );
  expect(v2ContractIssue(new Error("password=secret; https://private.test"))).toBe(
    "unrecognised shape",
  );
  expect(v2ContractIssue(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(
    "unrecognised shape",
  );
  expect(v2ContractIssue(new V2SharedServiceError("compatibility", "2.6.6 detail", "2.6.6"))).toBe(
    "missing shared service capability",
  );
});

it("admits experimental policies that cannot reach bigbud tools", () => {
  expect(() =>
    assertV2RequiredToolPolicies(
      [
        {
          policies: [
            { action: "experimental.tool.auto", resource: "shell:*", effect: "deny" },
            { action: "experimental.permission.save", resource: "*", effect: "deny" },
            { action: "experimental.server.pair", resource: "*", effect: "deny" },
          ],
        },
      ],
      ["bigbud_thread_v1_list_threads"],
    ),
  ).not.toThrow();
});

it.each(["mcp", "skill", "plugin"] as const)(
  "reconciles only the native legacy %s prefix migration",
  (prefix) => {
    const raw = { action: "integration.use", resource: `${prefix}:required`, effect: "deny" };
    const canonical = { ...raw, action: `${prefix}.use`, resource: "required" };
    expect(() =>
      assertV2RawPolicyProjection({ policies: [raw] }, { policies: [canonical] }),
    ).not.toThrow();
    expect(() =>
      assertV2RawPolicyProjection(
        { policies: [raw] },
        { policies: [{ ...canonical, effect: "allow" }] },
      ),
    ).toThrow();
  },
);

it("does not reinterpret a bare integration wildcard as plugin authority", () => {
  expect(() =>
    assertV2RawPolicyProjection(
      { policies: [{ action: "integration.use", resource: "*", effect: "deny" }] },
      { policies: [{ action: "plugin.use", resource: "*", effect: "deny" }] },
    ),
  ).toThrow();
});

it("blocks canonical plugin denial before any raw file inspection or installation", async () => {
  const entries = [
    {
      type: "document",
      info: { policies: [{ action: "plugin.use", resource: "*", effect: "deny" }] },
    },
  ];
  await expect(
    inspectV2PluginControls(
      entries as unknown as Parameters<typeof inspectV2PluginControls>[0],
      "/fixture/global",
      { signal: new AbortController().signal, assertCurrent: () => {} },
      "/fixture/workspace",
    ),
  ).rejects.toMatchObject({ diagnostic: { code: "policy-denied" } });
});
