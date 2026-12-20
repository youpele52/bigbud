// Proof that the server itself decided a capability fallback from the trusted user turn.
// Only this module can mint it; tool arguments are decoded data and can never carry the symbol.
const brand: unique symbol = Symbol("bigbud.workspace-fallback-authority");
const minted = new WeakSet<object>();

export interface WorkspaceFallbackAuthority {
  readonly [brand]: true;
  readonly origin: string;
  readonly callerThreadId: string;
  readonly projectId: string;
}

export function mintWorkspaceFallbackAuthority(
  origin: string,
  callerThreadId: string,
  projectId: string,
): WorkspaceFallbackAuthority {
  const value = Object.freeze({ [brand]: true as const, origin, callerThreadId, projectId });
  minted.add(value);
  return value;
}

/** Valid only for the exact calling thread and project it was minted for. */
export function isWorkspaceFallbackAuthority(
  value: unknown,
  callerThreadId: string,
  projectId: string,
) {
  if (typeof value !== "object" || value === null || !minted.has(value)) return false;
  const authority = value as WorkspaceFallbackAuthority;
  return authority.callerThreadId === callerThreadId && authority.projectId === projectId;
}
