import { lstat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";

export interface PlanSession {
  readonly sessionFile: string;
  readonly sessionId: string;
}

/** OMP local:// resolves below the session's artifact directory, not the project cwd. */
export async function planArtifactIdentity(session: PlanSession | undefined, candidate: unknown) {
  if (
    !session ||
    typeof candidate !== "string" ||
    !isAbsolute(candidate) ||
    normalize(candidate) !== candidate ||
    !/plan\.md$/i.test(candidate) ||
    !isAbsolute(session.sessionFile) ||
    !session.sessionFile.endsWith(".jsonl")
  )
    return;
  const artifacts = session.sessionFile.slice(0, -".jsonl".length);
  let root = join(artifacts, "local");
  let anchor = dirname(session.sessionFile);
  if (process.platform === "win32" && root.length >= 180) {
    if (!/^[\w.-]+$/.test(session.sessionId) || [".", ".."].includes(session.sessionId)) return;
    anchor = tmpdir();
    root = join(anchor, "omp-local", session.sessionId);
  }
  if (dirname(candidate) !== root) return;
  // Resolve only the owned anchor; neither its descendants nor the plan may redirect elsewhere.
  try {
    const [base, resolved, file] = await Promise.all([
      realpath(anchor),
      realpath(candidate),
      lstat(candidate, { bigint: true }),
    ]);
    if (
      resolved !== join(base, candidate.slice(anchor.length)) ||
      !file.isFile() ||
      file.nlink !== 1n ||
      !file.size
    )
      return;
    return [resolved, file.dev, file.ino, file.size, file.ctimeNs].join(":");
  } catch {
    return undefined;
  }
}
