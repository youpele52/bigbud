import { createHash } from "node:crypto";
import { parseSshExecutionTarget } from "./sshExecutionTarget.ts";

export function relayHostIdentity(targetId: string) {
  const target = parseSshExecutionTarget(targetId);
  if (!target) return undefined;
  const host = target.host.toLowerCase();
  const user = target.user ?? "";
  const port = String(Number(target.port ?? 22));
  if (
    !/^[\w.:-]{1,253}$/.test(host) ||
    !/^[\w.-]{0,64}$/.test(user) ||
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  )
    return undefined;
  const key = createHash("sha256")
    .update(JSON.stringify([user, host, port]))
    .digest("hex");
  const hostLabel = `${user ? `${user}@` : ""}${host}${port === "22" ? "" : `:${port}`}`;
  return { key, hostLabel };
}

type Preferences = {
  readonly terminalAgentHooksEnabled: boolean;
  readonly terminalHookHostOverrides: Readonly<Record<string, boolean>>;
};

export class DirectSshHookPolicy {
  private readonly observers = new Map<string, Set<AbortController>>();
  private settings: Preferences | undefined;

  apply(settings?: Preferences) {
    this.settings = settings;
    for (const [key, active] of this.observers) {
      if (this.enabled(key)) continue;
      for (const controller of active) controller.abort();
      this.observers.delete(key);
    }
  }

  private enabled(key: string) {
    return (
      this.settings?.terminalAgentHooksEnabled === true &&
      this.settings.terminalHookHostOverrides[key] !== false
    );
  }

  observe(targetId: string) {
    const host = relayHostIdentity(targetId);
    if (!host || !this.enabled(host.key)) return undefined;
    const controller = new AbortController();
    const active = this.observers.get(host.key) ?? new Set<AbortController>();
    active.add(controller);
    this.observers.set(host.key, active);
    return {
      signal: controller.signal,
      release: () => {
        active.delete(controller);
        if (!active.size && this.observers.get(host.key) === active)
          this.observers.delete(host.key);
      },
    };
  }
}
