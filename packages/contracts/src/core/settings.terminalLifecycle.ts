import { Effect, Schema } from "effect";

export const MAX_TERMINAL_HELPER_TARGETS = 64;

// Persist the exact saved target, not a display hostname, free-form URL or credential.
// This validates the identity shape only. The SSH owner still verifies each connection.
export const TerminalHelperTarget = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.makeFilter(
    (target) => {
      if (!/^ssh:[\x21-\x7e]+$/.test(target)) return false;
      const params = new URLSearchParams(target.slice(4));
      const seen = new Set<string>();
      for (const [field, value] of params) {
        if (seen.has(field)) return false;
        seen.add(field);
        switch (field) {
          case "host":
            if (!/^(?:[\w.][\w.-]*|[\da-fA-F:]+:[\da-fA-F:.]+)$/.test(value)) return false;
            break;
          case "user":
            if (!/^[\w.-]{1,64}$/.test(value)) return false;
            break;
          case "port":
            if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535)
              return false;
            break;
          case "auth":
            if (value !== "ssh-key" && value !== "password") return false;
            break;
          case "keyPath":
            if (!/^(?:~?\/|[a-zA-Z]:[\\/])[\w./\\-]+$/.test(value)) return false;
            break;
          case "transport":
            if (value !== "direct-ssh") return false;
            break;
          default:
            return false;
        }
      }
      return seen.has("host") && seen.has("transport");
    },
    { identifier: "DirectSshTerminalHelperTarget" },
  ),
);

const TerminalHelperTargets = Schema.Array(TerminalHelperTarget).check(
  Schema.isMaxLength(MAX_TERMINAL_HELPER_TARGETS),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length),
);

/**
 * Server-owned: the server decides at quit whether host terminals keep running. Off by default,
 * so quitting bigbud closes its terminals as it does today.
 */
export const TerminalLifecycleSettingsFields = {
  terminalsKeepRunningAfterQuit: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
  /** Runs new local terminals in the background terminal host. Read at startup; applies after a restart. */
  terminalHostEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  terminalHelperTargets: TerminalHelperTargets.pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
};

export const TerminalLifecycleSettingsPatchFields = {
  terminalsKeepRunningAfterQuit: Schema.optionalKey(Schema.Boolean),
  terminalHostEnabled: Schema.optionalKey(Schema.Boolean),
  terminalHelperTargets: Schema.optionalKey(TerminalHelperTargets),
};
