/** v2.2.6 packages/schema/src/config/policy.ts action set, frozen as a digest input: it feeds
 * V2_NATIVE_POLICY_PROJECTION and so the native contract/consumed-API digests that installed
 * bridge and qualification records bind to. It is NOT a schema requirement (see
 * V2_NATIVE_SCHEMA_REQUIRED_POLICY_ACTIONS); never edit it to admit a newer release. */
export const V2_NATIVE_POLICY_ACTIONS = [
  "provider.use",
  "tool.use",
  "integration.connect",
  "integration.use",
  "mcp.use",
  "skill.use",
  "plugin.use",
  "websearch.use",
] as const;

/** The only action every stable V2 schema must advertise (2.0.x exposed provider/tool/integration);
 * bigbud evaluates it against its own tools. Older/newer action sets are otherwise additive. */
export const V2_NATIVE_SCHEMA_REQUIRED_POLICY_ACTIONS = ["tool.use"] as const;

/** v2.4.4+/v2.4.6+ experimental actions. Native enforces them itself; bigbud reviews
 * `experimental.tool.auto` against its own auto-approved tools (PluginSetup.policy.native.ts). */
export const V2_NATIVE_EXPERIMENTAL_POLICY_ACTIONS = [
  "experimental.tool.auto",
  "experimental.permission.save",
  "experimental.server.pair",
] as const;

/** Every action bigbud can interpret in an observed config. A newer native schema may advertise
 * more; an unrecognised action actually present in config still fails closed at runtime. That
 * relies on native policies being visible through config.get (see requiredValues). */
export const V2_NATIVE_RECOGNIZED_POLICY_ACTIONS = [
  ...V2_NATIVE_POLICY_ACTIONS,
  ...V2_NATIVE_EXPERIMENTAL_POLICY_ACTIONS,
] as const;

export const V2_NATIVE_POLICY_PROJECTION = `policies:${V2_NATIVE_POLICY_ACTIONS.join("|")}:allow|deny`;

export interface V2ConfigPolicy {
  readonly action: (typeof V2_NATIVE_RECOGNIZED_POLICY_ACTIONS)[number];
  readonly resource: string;
  readonly effect: "allow" | "deny";
}

/** Native 2.2.3+ converts only the three legacy integration resource prefixes. */
export function normalizeV2NativePolicy(policy: V2ConfigPolicy): V2ConfigPolicy {
  if (policy.action !== "integration.use") return policy;
  const separator = policy.resource.indexOf(":");
  const prefix = policy.resource.slice(0, separator);
  if (separator < 0 || (prefix !== "mcp" && prefix !== "skill" && prefix !== "plugin"))
    return policy;
  return { ...policy, action: `${prefix}.use`, resource: policy.resource.slice(separator + 1) };
}
