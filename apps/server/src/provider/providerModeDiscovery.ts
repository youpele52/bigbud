import { nativeModeGroup } from "./providerModeGroups.native.ts";
import { bigbudAccessGroup } from "./providerModeGroups.ts";
import type { ServerProvider } from "@bigbud/contracts";
import type {
  ServerProviderModeGroup,
  ServerProviderModeOption,
} from "@bigbud/contracts/server/server.providerModes.ts";
import * as Schema from "effect/Schema";
import type { AcpSessionModeState } from "./acp/AcpRuntimeModel.ts";
import { cursorModeGroup } from "./Layers/Cursor/Provider.modes.ts";
import { devinModeGroup } from "./Layers/Devin/Provider.modes.ts";

import { seedProviderModeGroups } from "./providerModeGroups.ts";

// Only descriptive metadata crosses the discovery/cache boundary. Access tags always
// come from the adapter in the running build, never from a CLI or a cache file.
export const ModeListing = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  allowed: Schema.optional(Schema.Boolean),
  current: Schema.optional(Schema.Boolean),
});
export type ModeListing = typeof ModeListing.Type;
export const ModeListings = Schema.Record(Schema.String, Schema.Array(ModeListing));
export type ModeListings = typeof ModeListings.Type;

const codexModes = Schema.Struct({
  data: Schema.Array(Schema.Struct({ mode: Schema.String, name: Schema.String })),
});
const codexProfiles = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      allowed: Schema.Boolean,
      description: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
export function codexListings(modes: unknown, profiles: unknown): ModeListings {
  return {
    ...(Schema.is(codexModes)(modes)
      ? { mode: modes.data.map((row) => ({ id: row.mode, label: row.name })) }
      : {}),
    ...(Schema.is(codexProfiles)(profiles)
      ? {
          permissions: profiles.data.map((row) => ({
            id: row.id,
            allowed: row.allowed,
            ...(row.description ? { description: row.description } : {}),
          })),
        }
      : {}),
  };
}

export function acpListings(state: AcpSessionModeState | undefined): ModeListings {
  return state
    ? {
        mode: state.availableModes.map(({ id, name, description }) => ({
          id,
          label: name,
          description,
          current: id === state.currentModeId,
        })),
      }
    : {};
}

function discoveredGroup(
  provider: ServerProvider["provider"],
  seed: ServerProviderModeGroup,
  rows: readonly ModeListing[],
  source: "live" | "cache",
): ServerProviderModeGroup {
  const ids = new Set(rows.map((row) => row.id));
  if (
    !rows.length ||
    rows.length > 256 ||
    ids.size !== rows.length ||
    rows.some((row) => !row.id.trim() || row.id !== row.id.trim())
  )
    return seed;
  if (seed.id === "mode" && (provider === "cursor" || provider === "devin")) {
    const state = {
      currentModeId: rows.find((row) => row.current)?.id ?? rows[0]!.id,
      availableModes: rows.map((row) => ({
        id: row.id,
        name: row.label?.trim() || row.id,
        ...(row.description?.trim() ? { description: row.description.trim() } : {}),
      })),
    };
    return { ...(provider === "cursor" ? cursorModeGroup(state) : devinModeGroup(state)), source };
  }
  const base = seed;
  if (base.origin !== "native") return seed;
  const options = rows.map((row): ServerProviderModeOption => {
    const known = base.options.find((option) => option.id === row.id);
    return {
      ...(known ?? {
        id: row.id,
        grantsAccess: "approval-required",
        requiresAccess: "full-access",
        available: false,
        unavailableReason: "This option has not been qualified for this provider.",
      }),
      label: row.label?.trim() || known?.label || row.id,
      ...(row.description?.trim() ? { description: row.description.trim() } : {}),
      ...(row.allowed === false
        ? { available: false, unavailableReason: "Unavailable according to the provider." }
        : {}),
    };
  });
  return {
    ...base,
    source,
    options,
    legacySelection: Object.fromEntries(
      Object.entries(base.legacySelection).filter(([, id]) => ids.has(id)),
    ),
  };
}

export function discoveredModeGroups(
  provider: ServerProvider["provider"],
  listings: ModeListings = {},
  source: "live" | "cache" = "live",
) {
  if (provider === "opencodeV2" && listings.agent?.some((row) => row.id === "build")) {
    const planId = listings.agent.some((row) => row.id === "plan") ? "plan" : undefined;
    return [
      nativeModeGroup({
        id: "agent",
        label: "Agent",
        source,
        apply: "next-turn",
        defaultId: "build",
        planId,
        choices: listings.agent.map((row) => ({
          id: row.id,
          label: row.label?.trim() || row.id,
          description: row.description?.trim() || undefined,
          interaction: row.id === "plan" ? "plan" : undefined,
          requiresAccess:
            row.id === "build" || row.id === "plan" ? "approval-required" : "full-access",
        })),
      }),
      bigbudAccessGroup({
        levels: ["approval-required", "auto-accept-edits", "full-access"],
        plan: planId ? "native" : "rejected",
      }),
    ];
  }
  const groups = seedProviderModeGroups(provider).map((seed) =>
    discoveredGroup(provider, seed, listings[seed.id] ?? [], source),
  );
  return groups;
}

export const qualifiedModeGroups = seedProviderModeGroups;
