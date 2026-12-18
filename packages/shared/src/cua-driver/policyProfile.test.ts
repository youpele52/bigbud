import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  CUA_DRIVER_DENIED_TOOLS,
  CUA_DRIVER_POLICY_SHA256,
  CUA_DRIVER_POLICY_YAML,
  CUA_DRIVER_REQUIRED_TOOLS,
} from "./policy";
import {
  cuaDriverReleaseProfile,
  findCuaDriverReleaseProfile,
  isCuaDriverAllowedPolicyPair,
} from "./policyProfile";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const V1 = "520983778cb0b26ca1c909cc71c50852b54c0c5b10add02ec21b6002026be12b";
const V2 = "3eeb0e0e899709c69a75abb7eff60bd3ab5f8ae1796c4262da12ae5e5136a036";

describe("cua-driver release policy profiles", () => {
  it("keeps policy v1 byte-identical for 0.9.1 and 0.38.0", () => {
    expect(sha256(CUA_DRIVER_POLICY_YAML)).toBe(V1);
    expect(CUA_DRIVER_POLICY_SHA256).toBe(V1);
    for (const version of ["0.9.1", "0.38.0"] as const) {
      const profile = cuaDriverReleaseProfile(version);
      expect(profile.policy.version).toBe("1");
      expect(profile.policy.yaml).toBe(CUA_DRIVER_POLICY_YAML);
      expect(profile.policy.sha256).toBe(V1);
      expect(profile.policy.requiredTools).toEqual(CUA_DRIVER_REQUIRED_TOOLS);
    }
  });

  it("derives the 0.76.3 policy v2 digest from its exact canonical bytes", () => {
    const { policy } = cuaDriverReleaseProfile("0.76.3");
    expect(policy.version).toBe("2");
    expect(sha256(policy.yaml)).toBe(policy.sha256);
    expect(policy.sha256).toBe(V2);
    expect(policy.yaml.endsWith("\n")).toBe(true);
    expect(policy.yaml).not.toContain("\r");
  });

  it("allows exactly the 15 retained tools and preserves every denial", () => {
    const { policy } = cuaDriverReleaseProfile("0.76.3");
    expect(policy.requiredTools).toEqual([
      "start_session",
      "end_session",
      "health_report",
      "check_permissions",
      "list_apps",
      "list_windows",
      "get_window_state",
      "launch_app",
      "bring_to_front",
      "click",
      "drag",
      "scroll",
      "type_text",
      "press_key",
      "hotkey",
    ]);
    expect(policy.deniedTools).toEqual(CUA_DRIVER_DENIED_TOOLS);
    for (const tool of policy.requiredTools) {
      expect(CUA_DRIVER_REQUIRED_TOOLS as ReadonlyArray<string>).toContain(tool);
    }
    for (const denied of policy.deniedTools) {
      expect(policy.yaml).toContain(`deny:\n  tools:\n`);
      expect(policy.yaml).toContain(`    - ${denied}\n`);
      expect(policy.requiredTools).not.toContain(denied);
    }
  });

  it("never grants removed, replacement or newly available upstream tools", () => {
    const { policy } = cuaDriverReleaseProfile("0.76.3");
    const allowSection = policy.yaml.slice(0, policy.yaml.indexOf("deny:"));
    for (const tool of [
      "get_session_state",
      "get_accessibility_tree",
      "get_session",
      "escalate_session",
      "run_steps",
      "set_agent_cursor_badge",
      "agent_display",
      "set_window_frame",
      "page",
      "browser",
      "kill_app",
    ]) {
      expect(policy.requiredTools, tool).not.toContain(tool);
      expect(allowSection, tool).not.toContain(`- ${tool}\n`);
    }
  });

  it("binds PID-file and theme capabilities to the same profile", () => {
    expect(cuaDriverReleaseProfile("0.9.1")).toMatchObject({
      honoursPidFile: false,
      honoursCursorTheme: false,
    });
    for (const version of ["0.38.0", "0.76.3"] as const) {
      expect(cuaDriverReleaseProfile(version)).toMatchObject({
        version,
        honoursPidFile: true,
        honoursCursorTheme: true,
      });
    }
    expect(Object.isFrozen(cuaDriverReleaseProfile("0.76.3"))).toBe(true);
    expect(Object.isFrozen(cuaDriverReleaseProfile("0.76.3").policy.requiredTools)).toBe(true);
  });

  it("fails closed for unknown versions and mismatched policy pairs", () => {
    for (const version of ["0.76.4", "0.38", "", "toString", "__proto__", "constructor"]) {
      expect(findCuaDriverReleaseProfile(version), version).toBeNull();
      expect(isCuaDriverAllowedPolicyPair(version, V1)).toBe(false);
    }
    expect(isCuaDriverAllowedPolicyPair("0.38.0", V1)).toBe(true);
    expect(isCuaDriverAllowedPolicyPair("0.76.3", V2)).toBe(true);
    // A candidate never runs with v1, and the baseline never with v2.
    expect(isCuaDriverAllowedPolicyPair("0.76.3", V1)).toBe(false);
    expect(isCuaDriverAllowedPolicyPair("0.38.0", V2)).toBe(false);
  });
});
