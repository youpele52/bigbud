/**
 * Ownership-checked deletion of agy's native session files in bigbud's private profile.
 *
 * Adapted from upstream t3code `acp/AntigravitySessionFiles.ts` (`removeAntigravitySessionFiles`)
 * and `acp/AntigravityProfilePaths.ts` (no-link proof). agy 1.6.1 writes no `.meta` for an
 * unprompted session (G9), so ownership is proven by the caller instead of the SQLite read: a
 * probe deletes only the session it created in its own unique directory under
 * `<profile>/probes/`. Every path component must be a real directory or file under the
 * canonical profile; a symlink anywhere is refused.
 *
 * @module AntigravitySessionFiles
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { Effect } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";

import { ANTIGRAVITY_APP_DATA_DIR } from "./AntigravityAcpSupport.env.ts";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROBES_DIR = "probes";

/** Native ids are UUIDs; anything else could name another path. */
export function isAntigravityNativeSessionId(sessionId: string | undefined): sessionId is string {
  return sessionId !== undefined && SESSION_ID.test(sessionId);
}

/** The files and folders a session owns, relative to the profile (port map, G9). */
export function antigravitySessionFileSegments(sessionId: string): ReadonlyArray<{
  readonly segments: ReadonlyArray<string>;
  readonly kind: "file" | "directory";
}> {
  const conversation = (suffix: string) => ({
    segments: [ANTIGRAVITY_APP_DATA_DIR, "conversations", `${sessionId}${suffix}`],
    kind: "file" as const,
  });
  return [
    conversation(".db"),
    conversation(".db-wal"),
    conversation(".db-shm"),
    conversation(".db-journal"),
    conversation(".meta"),
    { segments: [ANTIGRAVITY_APP_DATA_DIR, "brain", sessionId], kind: "directory" },
    {
      segments: [ANTIGRAVITY_APP_DATA_DIR, "annotations", `${sessionId}.pbtxt`],
      kind: "file",
    },
  ];
}

function canonical(path: string): string | undefined {
  try {
    return NodeFS.realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * The literal path below the canonical profile when every component exists with the expected
 * type and none is a link; undefined otherwise (including when it does not exist).
 */
export function antigravityManagedPath(
  profileRoot: string,
  segments: ReadonlyArray<string>,
  kind: "file" | "directory",
): string | undefined {
  let current = profileRoot;
  for (const [index, segment] of segments.entries()) {
    current = NodePath.join(current, segment);
    let info: NodeFS.Stats;
    try {
      info = NodeFS.lstatSync(current);
    } catch {
      return undefined;
    }
    const expectFile = kind === "file" && index === segments.length - 1;
    if (info.isSymbolicLink() || (expectFile ? !info.isFile() : !info.isDirectory())) {
      return undefined;
    }
  }
  return canonical(current) === current ? current : undefined;
}

export type AntigravitySessionFileRemoval = "removed" | "invalid-session-id" | "missing-profile";

/** Deletes a session's files; call only after the agent process that used it has exited. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: { readonly profileDirectory: string; readonly sessionId: string | undefined }) {
    if (!isAntigravityNativeSessionId(input.sessionId)) return "invalid-session-id" as const;
    const sessionId = input.sessionId;
    const profileRoot = canonical(input.profileDirectory);
    if (profileRoot === undefined) return "missing-profile" as const;
    yield* Effect.sync(() => {
      for (const { segments, kind } of antigravitySessionFileSegments(sessionId)) {
        const path = antigravityManagedPath(profileRoot, segments, kind);
        if (path !== undefined)
          NodeFS.rmSync(path, { recursive: kind === "directory", force: true });
      }
    });
    return "removed" as const;
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not remove Antigravity session files.", { cause }).pipe(
      Effect.as("missing-profile" as const),
    ),
  ),
);

/** Creates a unique 0700 working directory for one discovery probe under `<profile>/probes/`. */
export const makeAntigravityProbeDirectory = Effect.fn("makeAntigravityProbeDirectory")(function* (
  profileDirectory: string,
) {
  return yield* Effect.try({
    try: () => {
      const probes = NodePath.join(profileDirectory, PROBES_DIR);
      NodeFS.mkdirSync(probes, { recursive: true, mode: 0o700 });
      return NodeFS.realpathSync.native(NodeFS.mkdtempSync(NodePath.join(probes, "probe-")));
    },
    catch: (cause) =>
      new EffectAcpErrors.AcpTransportError({
        detail: "The Antigravity probe directory could not be created.",
        cause,
      }),
  });
});

/** True only for a direct child of `<canonical profile>/probes/` that is a real directory. */
export function isAntigravityProbeDirectory(
  profileDirectory: string,
  probeDirectory: string,
): boolean {
  const profileRoot = canonical(profileDirectory);
  if (profileRoot === undefined) return false;
  const name = NodePath.basename(probeDirectory);
  return (
    name.startsWith("probe-") &&
    antigravityManagedPath(profileRoot, [PROBES_DIR, name], "directory") === probeDirectory
  );
}

/**
 * Removes the probe session's files and its working directory. The probe proves ownership: it
 * created `sessionId` with `probeDirectory` as cwd, and that directory is bigbud's own.
 */
export const removeAntigravityProbeSession = Effect.fn("removeAntigravityProbeSession")(
  function* (input: {
    readonly profileDirectory: string;
    readonly probeDirectory: string;
    readonly sessionId: string | undefined;
  }) {
    if (!isAntigravityProbeDirectory(input.profileDirectory, input.probeDirectory)) {
      return "not-a-probe-directory" as const;
    }
    const removal = yield* removeAntigravitySessionFiles(input);
    yield* Effect.sync(() => NodeFS.rmSync(input.probeDirectory, { recursive: true, force: true }));
    return removal;
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not remove the Antigravity probe directory.", { cause }).pipe(
      Effect.as("not-a-probe-directory" as const),
    ),
  ),
);
