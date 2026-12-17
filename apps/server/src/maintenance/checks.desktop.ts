import * as Effect from "effect/Effect";
import type { DesktopFacts } from "@bigbud/contracts/server/maintenance.transport.ts";
import { desktopInstallation } from "./inventory.ts";
import { allowed } from "./operations.ts";
import type { Owner } from "./owner.ts";
import { checksEnabled, schedule, type PolicySnapshot } from "./policy.ts";
import { sourceChecks } from "./checks.ts";
import { stagedDesktopOperation } from "./staged.ts";

export async function checkDesktop(
  owner: Owner,
  state: PolicySnapshot,
  facts: DesktopFacts,
  manual: boolean,
  next: Map<string, number>,
) {
  const { desktop, sql, policy } = owner;
  const checks = sourceChecks(owner);
  const current = desktopInstallation(facts);
  const saved = state.items.get("desktop");
  const window = await schedule(owner.request, state.policy, saved?.checked ?? null);
  if (window.next_due_unix_seconds) next.set("desktop", window.next_due_unix_seconds * 1000);
  if (!manual && facts.state.status === "downloaded") {
    const operation = await Effect.runPromise(
      stagedDesktopOperation(sql, facts.state.downloadedVersion, current.evidence),
    );
    const permitted = !!operation && (await allowed(owner, current, state));
    await desktop.run(
      permitted ? "allow-quit" : "deny-quit",
      facts.state.downloadedVersion,
      Date.now() + 45000,
      operation,
      facts.policyGeneration,
    );
  }
  if (!facts.online || (!manual && !state.policy.checks)) return { proceed: false, warning: null };
  if (!manual && !checksEnabled(state, "desktop")) return { proceed: true, warning: null };
  const cooldown = await checks.pending(current);
  if (!manual && cooldown && cooldown.due > Date.now()) {
    next.set("desktop", cooldown.due);
    return { proceed: true, warning: "Update check postponed. Maintenance will try again." };
  }
  if (
    facts.state.enabled &&
    (manual ||
      window.is_due ||
      !!cooldown ||
      (facts.state.status === "idle" && !!saved?.offered)) &&
    !["downloading", "downloaded", "installing"].includes(facts.state.status)
  ) {
    const accepted = await desktop.run("check", null, Date.now() + 10000);
    const result = desktop.facts()?.state;
    if (accepted && result && ["available", "up-to-date"].includes(result.status)) {
      await Effect.runPromise(
        policy.checkedOffer("desktop", current.evidence, result.availableVersion, saved?.evidence),
      );
      if (cooldown) await checks.clear(current);
      next.delete("desktop");
      return { proceed: true, warning: null, checked: true };
    } else if (result?.status === "error" && result.errorContext === "check") {
      next.set("desktop", await checks.postpone(current, state.policy, true));
      return { proceed: true, warning: "Update check postponed. Maintenance will try again." };
    }
  }
  return { proceed: true, warning: null };
}
