import { posix, win32 } from "node:path";
import type {
  WorkspaceDestinationMetadata,
  WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { isWindowsAbsolutePath } from "@bigbud/shared/path";

type Platform = WorkspaceDestinationOwner["platform"];

/** The owner's own path syntax. Never join a Windows owner's paths with `posix`. */
export const destinationPaths = (platform: Platform) => (platform === "win32" ? win32 : posix);

/** The `NAME~N.EXT` shape of a generated 8.3 alias, which can address a long-named sibling. */
function shortNameShape(part: string) {
  const dot = part.lastIndexOf(".");
  const [base, extension] = dot < 0 ? [part, ""] : [part.slice(0, dot), part.slice(dot + 1)];
  const tilde = base.lastIndexOf("~");
  return (
    tilde > 0 && base.length <= 8 && extension.length <= 3 && /^\d+$/.test(base.slice(tilde + 1))
  );
}

/** Mirrors the Windows owner's own rules (`scoped.windows.names.rs`). */
function validPart(part: string, platform: Platform) {
  if (!part || part === "." || part === ".." || part.includes("\0") || /[\\/]/.test(part))
    return false;
  if (platform !== "win32") return true;
  return (
    !/[<>:"|?*]|[. ]$/.test(part) &&
    !Array.from(part).some((c) => c.charCodeAt(0) < 32) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part) &&
    !shortNameShape(part)
  );
}

/** Validate before normalization. UNC/device namespaces could select a different owner. */
export function destinationPath(raw: string, platform: Platform): string | null {
  if (raw.length > 4096) return null;
  const windows = platform === "win32";
  if (windows ? !isWindowsAbsolutePath(raw) || raw.startsWith("\\") : !raw.startsWith("/"))
    return null;
  const path = windows ? win32 : posix;
  const value = windows ? raw.replaceAll("/", "\\") : raw;
  const root = path.parse(value).root;
  if (value === root) return root;
  const parts = value.slice(root.length).split(path.sep);
  if (parts.at(-1) === "") parts.pop();
  if (parts.length > 256 || !parts.every((part) => validPart(part, platform))) return null;
  return root + parts.join(path.sep);
}

export function matchesDestinationPath(metadata: WorkspaceDestinationMetadata, expected: string) {
  const {
    owner: { platform },
    canonicalRoot,
    suffix,
    scope,
    leafIdentity,
  } = metadata;
  if (
    destinationPath(canonicalRoot, platform) !== canonicalRoot ||
    suffix.length > 256 ||
    !suffix.every((part) => validPart(part, platform))
  )
    return false;
  if (suffix.length === 0) {
    if (scope !== "subtree" || leafIdentity !== metadata.rootIdentity) return false;
  } else if (leafIdentity !== null && (scope !== "file" || suffix.length !== 1)) return false;
  return destinationPaths(platform).join(canonicalRoot, ...suffix) === expected;
}

/** Entry names are relative to the pinned directory, not the thread or project. */
export function isWorkspaceDestinationEntry(metadata: WorkspaceDestinationMetadata, entry: string) {
  const {
    owner: { platform },
    suffix,
    scope,
  } = metadata;
  if (entry.length > 4096) return false;
  const parts = entry === "" ? [] : entry.split(platform === "win32" ? /[\\/]/ : "/");
  if (parts.length > 256 || !parts.every((part) => validPart(part, platform))) return false;
  if (scope === "file" && (!suffix.length || parts.length !== suffix.length)) return false;
  return suffix.every((part, index) => parts[index] === part);
}

/** Conservatively compare restrictions after resolution. Account or transport aliases
 * on the same host may still address the same object. Treat ambiguous case and
 * normalization on desktop volumes as overlapping, never as proof of authority. */
export function workspaceScopesOverlap(
  a: WorkspaceDestinationMetadata,
  b: WorkspaceDestinationMetadata,
) {
  if (a.owner.backendId !== b.owner.backendId || a.owner.hostIdentity !== b.owner.hostIdentity)
    return false;
  if (a.owner.platform !== b.owner.platform) return true;
  if (a.leafIdentity && a.leafIdentity === b.leafIdentity) return true;
  if ((a.scope === "subtree" || b.scope === "subtree") && a.rootIdentity === b.rootIdentity)
    return true;
  const paths = destinationPaths(a.owner.platform);
  const canonical = (d: WorkspaceDestinationMetadata) => {
    const value = paths.join(d.canonicalRoot, ...d.suffix);
    return d.owner.platform === "linux" ? value : value.normalize("NFD").toUpperCase();
  };
  const left = canonical(a),
    right = canonical(b);
  return (
    left === right ||
    (a.scope === "subtree" && isWorkspaceDestinationEntry(a, paths.relative(left, right))) ||
    (b.scope === "subtree" && isWorkspaceDestinationEntry(b, paths.relative(right, left)))
  );
}

/** Compare owner object identities, not project names, path prefixes or transport aliases. */
export function sameWorkspaceDestination(
  a: WorkspaceDestinationMetadata,
  b: WorkspaceDestinationMetadata,
) {
  if (
    a.owner.backendId !== b.owner.backendId ||
    a.owner.hostIdentity !== b.owner.hostIdentity ||
    a.owner.accountIdentity !== b.owner.accountIdentity ||
    a.owner.platform !== b.owner.platform
  )
    return false;
  if (a.leafIdentity !== null || b.leafIdentity !== null) return a.leafIdentity === b.leafIdentity;
  return (
    a.rootIdentity === b.rootIdentity &&
    a.suffix.length === b.suffix.length &&
    a.suffix.every((part, i) => part === b.suffix[i])
  );
}
