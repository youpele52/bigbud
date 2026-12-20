import type { WorkspaceIntent } from "./WorkspaceTaskIntent.ts";
import type { WorkspaceRouteUnavailableReason } from "./WorkspaceRouteSupport.ts";

/** At most this many project threads per user turn; more targets get one question. */
export const WORKSPACE_FALLBACK_LIMIT = 4;

export interface FallbackTarget {
  /** Project name exactly as the user wrote it; resolved against the catalog later. */
  readonly literal: string;
  /** The user's own words for this project, passed verbatim to the new thread. */
  readonly task: string;
}
export type FallbackPlan =
  | { readonly kind: "none" }
  | { readonly kind: "targets"; readonly targets: readonly FallbackTarget[] };

const none: FallbackPlan = { kind: "none" };
const optOut =
  /\b(?:(?:in|from) this (?:thread|chat|conversation)|here|directly|(?:don['’]t|do not|never) (?:create|start|open|make|spawn) (?:a |any )?(?:new )?(?:thread|chat|worker)s?|without (?:a |any )?(?:new )?(?:thread|chat|worker)s?)\b/iu;
const pathLike = /[\\/~]|^\.|^[a-z]:/iu;
const sameHost = (host: string | undefined) =>
  host === undefined || host.toLowerCase() === "this computer";

/**
 * Only complete requests the deterministic parser already understands qualify. Every clause
 * must name exactly one registered project by name. Paths, hosts, transfers, moves and
 * opt-out phrasing keep today's behavior; the caller never guesses a project.
 */
export function planWorkspaceFallback(text: string, intent: WorkspaceIntent): FallbackPlan {
  if (intent.kind !== "new" || intent.clauses.length === 0 || optOut.test(text)) return none;
  const byProject = new Map<string, { literal: string; parts: string[] }>();
  for (const clause of intent.clauses) {
    if (clause.action === "copy" || clause.action === "move" || clause.recipientId) return none;
    const literals = new Set<string>();
    for (const target of clause.targets) {
      if (!sameHost(target.host) || target.worktreePath || pathLike.test(target.literal))
        return none;
      literals.add(target.literal.trim());
    }
    const [literal] = literals;
    if (literals.size !== 1 || !literal) return none;
    const key = literal.toLowerCase();
    const entry = byProject.get(key) ?? { literal, parts: [] };
    entry.parts.push(text.slice(clause.start, clause.end).trim());
    byProject.set(key, entry);
  }
  // The caller resolves every name before applying WORKSPACE_FALLBACK_LIMIT.
  const groups = [...byProject.values()];
  return {
    kind: "targets",
    targets: groups.map((g) => ({ literal: g.literal, task: g.parts.join(". ") })),
  };
}

const reasons: Record<WorkspaceRouteUnavailableReason, string> = {
  "platform-unsupported": "direct cross-project access isn't supported on this computer yet",
  "provider-unqualified": "this thread's provider can't be isolated for cross-project access",
  "sandbox-probe-failed": "the isolation check failed on this computer",
  "owner-capability-missing": "the target's file owner lacks the required capability",
  "session-not-isolated": "this thread isn't an isolated session, so it can't reach other projects",
};

export function fallbackReasonText(reason: WorkspaceRouteUnavailableReason) {
  return reasons[reason];
}

export interface StartedFallback {
  readonly projectTitle: string;
  readonly childThreadId: string;
  readonly title: string;
  readonly replayed: boolean;
}

// Server-authored text: names only server-resolved projects and IDs, never model output.
export function fallbackNotice(
  reason: WorkspaceRouteUnavailableReason,
  started: readonly StartedFallback[],
  failed: readonly string[],
) {
  const lines = started.map(
    (s) =>
      `- ${JSON.stringify(s.projectTitle)}: thread ${JSON.stringify(s.title)} (${s.childThreadId})`,
  );
  const head = started.length
    ? `I couldn't do this from here because ${fallbackReasonText(reason)}. I started it in ${started.length === 1 ? "a new thread" : "new threads"} in the target project instead and will report back when ${started.length === 1 ? "it finishes" : "they finish"}:`
    : `I couldn't do this from here because ${fallbackReasonText(reason)}.`;
  const tail = failed.length
    ? `\nNo thread could be started for ${failed.map((f) => JSON.stringify(f)).join(", ")}. Nothing was changed there; open that project and ask again.`
    : "";
  return `${head}${lines.length ? `\n${lines.join("\n")}` : ""}${tail}`;
}

export function tooManyNotice(literals: readonly string[]) {
  return `This request names ${literals.length} projects (${literals.map((l) => JSON.stringify(l)).join(", ")}). I can start at most ${WORKSPACE_FALLBACK_LIMIT} project threads at once. Nothing was started; name up to ${WORKSPACE_FALLBACK_LIMIT} projects.`;
}

export function fallbackTitle(task: string) {
  const single = task.replace(/\s+/gu, " ").trim();
  return single.length <= 80 ? single : `${single.slice(0, 79).trimEnd()}…`;
}
