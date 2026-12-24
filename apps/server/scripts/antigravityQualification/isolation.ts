/**
 * Step 10 (A2, A10; G2, G9): what agy writes, probe-session deletion, and the
 * user's own conversation list. Only names are listed; no file is opened.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { APP_DATA_DIR, listNames, makeProfile, spawnAgy } from "./env.ts";
import { handshake, REQUEST_TIMEOUT_MS } from "./protocol.ts";
import { workDir, type Evidence } from "./steps.free.ts";

/** Read-only listing of the user's own saved conversations (never their files). */
export function userConversationList(): { exit: number | null; text: string } {
  const r = Bun.spawnSync([process.env.AGY_BIN ?? "agy", "conversations", "list"], {
    timeout: REQUEST_TIMEOUT_MS,
    cwd: "/tmp",
  });
  return { exit: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
}

/** Paths upstream deletes for a probe session (AntigravitySessionFiles.ts:170-200). */
export function sessionFilePaths(profile: string, sessionId: string): string[] {
  const acp = join(profile, APP_DATA_DIR);
  const base = join(acp, "conversations", sessionId);
  return [
    ...[".db", ".db-wal", ".db-shm", ".db-journal", ".meta"].map((s) => `${base}${s}`),
    join(acp, "brain", sessionId),
    join(acp, "annotations", `${sessionId}.pbtxt`),
  ];
}

export function removeSessionFiles(profile: string, sessionId: string): void {
  if (!/^[0-9a-f-]{36}$/.test(sessionId)) throw new Error("not a native session id");
  for (const path of sessionFilePaths(profile, sessionId))
    rmSync(path, { recursive: true, force: true });
}

export async function stepIsolation(): Promise<Evidence> {
  const profile = makeProfile("probe");
  const cwd = workDir("probe");
  const client = spawnAgy("probe", profile, cwd);
  const hs = await handshake(client, cwd);
  await client.kill();
  const sessionId = hs.sessionId;
  const namesBefore = listNames(profile);
  const mentioningBefore = sessionId ? namesBefore.filter((n) => n.includes(sessionId)) : [];
  if (sessionId) removeSessionFiles(profile, sessionId);
  const namesAfter = listNames(profile);
  const leftovers = sessionId ? namesAfter.filter((n) => n.includes(sessionId)) : [];
  // A restart on the same profile must not resurrect the removed session.
  const again = spawnAgy("probe-again", profile, cwd);
  const resumeRemoved = sessionId
    ? await handshake(again, cwd, { skipSession: true }).then(() =>
        again.request("session/resume", { sessionId, cwd, mcpServers: [] }),
      )
    : undefined;
  const list = sessionId ? await again.request("session/list", {}, REQUEST_TIMEOUT_MS) : undefined;
  await again.kill();
  return {
    profileNames: namesBefore.filter((n) => !n.includes("/builtin/")),
    sessionFilesFound: mentioningBefore,
    sessionFilesExpected: sessionId
      ? sessionFilePaths(profile, sessionId).map((p) => ({
          path: p.slice(profile.length + 1),
          existed: mentioningBefore.some((n) => p.endsWith(n.replace(/\/$/, ""))),
        }))
      : [],
    leftoversAfterDelete: leftovers,
    resumeAfterDelete: resumeRemoved,
    sessionListAfterDelete: list,
    workDirAfter: listNames(cwd),
    workDirHasDotGemini: existsSync(join(cwd, ".gemini")),
  };
}
