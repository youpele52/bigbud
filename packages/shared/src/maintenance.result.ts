const summaries = {
  "verified-resolved": "Repair completed and health was verified.",
  "waiting-for-activation": "The repair is waiting for activation before it can be verified.",
  blocked: "The repair could not continue safely. Review Maintenance for the next step.",
  unresolved: "The repair outcome could not be verified. Review Maintenance before retrying.",
} as const;
export function maintenanceResultSummary(outcome: keyof typeof summaries, action?: string) {
  if (outcome === "verified-resolved") {
    if (action === "transaction.retried")
      return "The original installer retried the update. The expected version is active and passed its health check.";
    if (action === "already.healthy")
      return "The expected version was already active and passed its health check. No further installation was needed.";
  }
  return summaries[outcome];
}
export function matchesMaintenanceSummary(outcome: unknown, action: unknown, summary: unknown) {
  if (
    typeof outcome !== "string" ||
    !Object.hasOwn(summaries, outcome) ||
    typeof summary !== "string"
  )
    return false;
  const key = outcome as keyof typeof summaries;
  return (
    summary === summaries[key] ||
    summary === maintenanceResultSummary(key, typeof action === "string" ? action : undefined)
  );
}
