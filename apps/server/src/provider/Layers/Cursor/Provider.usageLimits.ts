import type { CursorSettings, ServerProvider } from "@bigbud/contracts";
import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { cursorBinaryPath } from "../../acp/CursorAcpSupport.ts";
import {
  makeHttpUsageLimitsReader,
  withHttpUsageLimits,
  withProviderUsageLimits,
} from "../../providerUsageLimits.http.ts";
import { detectCursorHostFromVersion, resolveCursorHost } from "./Provider.host.ts";
import { makeGrokUsageLimitsReader } from "./Provider.usageLimits.grok.ts";
import { readCursorUsageCredential } from "./Provider.usageLimits.credentials.ts";
import { normalizeCursorUsageLimits } from "./Provider.usageLimits.normalize.ts";

const readGrokUsageLimits = makeGrokUsageLimitsReader();

// Undocumented dashboard endpoint, isolated from the Cursor CLI integration.
// Reference: https://github.com/steipete/CodexBar/blob/b0aa7fe0add90b06e3614328715d827f1c898a0f/docs/cursor.md
export const readCursorUsageLimits = makeHttpUsageLimitsReader({
  source: "cursor-dashboard",
  url: "https://cursor.com/api/usage-summary",
  loadCredential: readCursorUsageCredential,
  normalize: normalizeCursorUsageLimits,
});

/**
 * Attaches usage to a status snapshot from the source for its host: `grok usage --json` on
 * Grok Build, the legacy dashboard otherwise. The host comes from the probed version, so no
 * extra process runs to find it.
 */
export function withCursorHostUsageLimits(
  snapshot: ServerProvider,
  settings: CursorSettings,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) {
  return detectCursorHostFromVersion(snapshot.version ?? "") === "grok-unified"
    ? withProviderUsageLimits(snapshot, readGrokUsageLimits(cursorBinaryPath(settings), spawner))
    : withHttpUsageLimits(snapshot, readCursorUsageLimits);
}

/** A manual usage refresh, choosing the source by the configured binary's host. */
export function readCursorHostUsageLimits(
  settings: CursorSettings,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): Effect.Effect<ServerProviderUsageLimits> {
  const binaryPath = cursorBinaryPath(settings);
  return resolveCursorHost(binaryPath, spawner).pipe(
    Effect.flatMap((host) =>
      host === "grok-unified"
        ? readGrokUsageLimits(binaryPath, spawner, true)
        : Effect.promise((signal) => readCursorUsageLimits(signal, true)),
    ),
  );
}
