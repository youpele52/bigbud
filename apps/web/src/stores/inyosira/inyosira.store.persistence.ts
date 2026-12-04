import {
  THREAD_ORGANIZATION_STATES,
  type ThreadOrganizationState,
} from "@bigbud/contracts/orchestration/orchestration.organization.ts";

import { claimCalmStartup } from "../../lib/calmStartup";

export type SidebarArrangement = "projects" | "inyosira";

export interface PersistedInyosiraState {
  readonly arrangement: SidebarArrangement;
  readonly collapsedStates: readonly ThreadOrganizationState[];
}

const PERSISTED_INYOSIRA_STATE_KEY = "bigbud:inyosira-ui:v1";

export const DEFAULT_PERSISTED_INYOSIRA_STATE: PersistedInyosiraState = {
  arrangement: "projects",
  collapsedStates: [],
};

/** A calm launch shows what needs attention now and folds away what can wait. */
export const CALM_INYOSIRA_COLLAPSED_STATES: readonly ThreadOrganizationState[] = ["later", "done"];

const isState = (value: unknown): value is ThreadOrganizationState =>
  (THREAD_ORGANIZATION_STATES as readonly unknown[]).includes(value);

function readStoredInyosiraState(): PersistedInyosiraState {
  try {
    const raw = window.localStorage.getItem(PERSISTED_INYOSIRA_STATE_KEY);
    if (!raw) return DEFAULT_PERSISTED_INYOSIRA_STATE;
    const parsed = JSON.parse(raw) as Partial<Record<keyof PersistedInyosiraState, unknown>>;
    return {
      arrangement: parsed.arrangement === "inyosira" ? "inyosira" : "projects",
      collapsedStates: Array.isArray(parsed.collapsedStates)
        ? parsed.collapsedStates.filter(isState)
        : [],
    };
  } catch {
    return DEFAULT_PERSISTED_INYOSIRA_STATE;
  }
}

/** Reads the arrangement and collapsed groups, ignoring anything malformed. A calm launch keeps
 * the arrangement, resets the groups, and writes that back for the rest of the launch. */
export function readPersistedInyosiraState(): PersistedInyosiraState {
  if (typeof window === "undefined") return DEFAULT_PERSISTED_INYOSIRA_STATE;
  const stored = readStoredInyosiraState();
  if (!claimCalmStartup(PERSISTED_INYOSIRA_STATE_KEY)) return stored;
  const calm = { arrangement: stored.arrangement, collapsedStates: CALM_INYOSIRA_COLLAPSED_STATES };
  persistInyosiraState(calm);
  return calm;
}

export function persistInyosiraState(state: PersistedInyosiraState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PERSISTED_INYOSIRA_STATE_KEY,
      JSON.stringify({ arrangement: state.arrangement, collapsedStates: state.collapsedStates }),
    );
  } catch {
    // Storage can be full or unavailable; the arrangement still applies for this session.
  }
}
