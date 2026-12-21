/** Canonical coding broker tools, registered natively as `bigbud_<name>`. */
export const V2_CODING_TOOLS = [
  "read",
  "list",
  "write",
  "edit",
  "skill",
  "check",
  "shell",
  "orchestration",
] as const;

export const V2_CODING_SHARED_PERMISSION = "bigbud_coding";

/** Native permission actions bigbud allows for its coding broker, which then approves per mode. */
export const V2_CODING_PERMISSION_ACTIONS = [
  V2_CODING_SHARED_PERMISSION,
  ...V2_CODING_TOOLS.map((name) => `bigbud_${name}`),
] as const;
