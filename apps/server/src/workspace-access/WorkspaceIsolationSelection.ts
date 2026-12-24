import type { WorkspaceIsolationProvider as Provider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { workspaceIsolationSupport } from "./WorkspaceRouteSupport.ts";

const draftTtlMs = 15 * 60 * 1000;
const capacity = 256;

/** Validate the literal spelling too: URL normalization must not admit aliases, userinfo or path traversal. */
export function isolatedEndpoint(provider: Provider, env: NodeJS.ProcessEnv = process.env) {
  if (env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1") return null;
  const endpoint = env[isolatedEndpointVariables[provider]];
  return endpoint && matchesIsolationEndpoint(provider, endpoint) ? endpoint : null;
}

export const isolatedEndpointVariables = {
  codex: "BIGBUD_ISOLATED_CODEX_RESPONSES_URL",
  claudeAgent: "BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN",
  copilot: "BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL",
  pi: "BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN",
} as const satisfies Record<Provider, string>;

// Claude and Pi append their own API path; Codex and Copilot take the `/v1` base.
const originOnly = (provider: Provider) => provider === "claudeAgent" || provider === "pi";

export function matchesIsolationEndpoint(provider: Provider, endpoint: string) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(\/v1)?$/u.exec(endpoint);
  if (!match || Number(match[1]) > 65535 || !!match[2] === originOnly(provider)) return false;
  const url = new URL(endpoint);
  return !!url.port && url.href === (originOnly(provider) ? `${endpoint}/` : endpoint);
}

export function isolatedCodexEndpoint(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
) {
  return workspaceIsolationSupport({ platform, arch, provider: "codex" }).supported
    ? isolatedEndpoint("codex", env)
    : null;
}

/** A provider preference is not a workspace grant. Nothing supplied by the client selects an endpoint. */
export function makeWorkspaceIsolationSelection({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  now = () => performance.now(),
}: {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly now?: () => number;
} = {}) {
  const endpoints = new Map<Provider, string>();
  for (const provider of ["codex", "claudeAgent", "copilot", "pi"] as const) {
    if (!workspaceIsolationSupport({ platform, arch, provider }).supported) continue;
    const endpoint = isolatedEndpoint(provider, env);
    if (endpoint) endpoints.set(provider, endpoint);
  }
  const disabled = env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1";
  const endpointFor = (provider: Provider) => (disabled ? null : (endpoints.get(provider) ?? null));
  // Only transient selections use a TTL. A confirmed desktop choice remains
  // restrictive even without an endpoint, until a safe disable or final purge.
  const confirmed = new Set<string>();
  const entries = new Map<string, { provider: Provider; expires: number | null }>();
  const providerFor = (id: string) => {
    const entry = entries.get(id);
    if (!entry) return undefined;
    if (confirmed.has(id) || entry.expires === null || entry.expires > now()) return entry.provider;
    entries.delete(id);
    return undefined;
  };
  const selected = (id: string) => providerFor(id) !== undefined;
  const active = (id: string) => entries.get(id)?.expires === null;
  const canSelect = (id: string, value: boolean, provider: Provider) => {
    const previous = providerFor(id);
    if (
      disabled ||
      (!endpointFor(provider) && (value || !confirmed.has(id))) ||
      !id ||
      id !== id.trim() ||
      id.length > 512 ||
      active(id) ||
      (previous && previous !== provider)
    )
      return false;
    if (!value) return true;
    if (entries.size >= capacity) for (const key of entries.keys()) providerFor(key);
    return !!previous || entries.size < capacity;
  };
  const select = (id: string, value: boolean, provider: Provider = "codex") => {
    if (confirmed.has(id) || !canSelect(id, value, provider)) return false;
    if (value) entries.set(id, { provider, expires: now() + draftTtlMs });
    else entries.delete(id);
    return true;
  };
  const activate = (id: string, provider: Provider = "codex") => {
    if (!endpointFor(provider) || providerFor(id) !== provider) return false;
    entries.set(id, { provider, expires: null });
    return true;
  };
  // Called only for a trusted persisted marker after provider, mode and targets match.
  const restore = (id: string, provider: Provider) =>
    (selected(id) || select(id, true, provider)) && activate(id, provider);
  function pin(id: string, provider: Provider) {
    confirmed.add(id);
    if (!active(id)) entries.set(id, { provider, expires: 0 });
  }
  const hydrate = Effect.fn("WorkspaceIsolationSelection.hydrate")(function* (
    sql: SqlClient.SqlClient,
  ) {
    const rows = yield* sql<{
      thread_id: string;
      provider: Provider;
    }>`SELECT thread_id,provider FROM workspace_isolation_fences LIMIT ${capacity + 1}`;
    if (rows.length > capacity)
      return yield* Effect.die(new Error("Isolation fence capacity exceeded."));
    for (const row of rows) pin(row.thread_id, row.provider);
  });
  // Called inside the authenticated command barrier after history and ownership
  // checks. Publish to the in-memory admission path only after the outer commit.
  const confirm = Effect.fn("WorkspaceIsolationSelection.confirm")(function* (
    sql: SqlClient.SqlClient,
    id: string,
    value: boolean,
    provider: Provider,
  ) {
    if (!canSelect(id, value, provider)) return false;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if (value)
          yield* sql`INSERT INTO workspace_isolation_fences(thread_id,provider) VALUES(${id},${provider}) ON CONFLICT(thread_id) DO NOTHING`;
        else
          yield* sql`DELETE FROM workspace_isolation_fences WHERE thread_id=${id} AND provider=${provider}`;
        const [row] = yield* sql<{
          provider: Provider;
        }>`SELECT provider FROM workspace_isolation_fences WHERE thread_id=${id}`;
        if (value ? row?.provider !== provider : !!row) return false;
        yield* sql.afterCommit(
          Effect.sync(() => {
            if (value) pin(id, provider);
            else {
              confirmed.delete(id);
              entries.delete(id);
            }
          }),
        );
        return true;
      }),
    );
  });
  return {
    endpoint: endpointFor("codex"),
    disabled,
    confirmed: (id: string) => confirmed.has(id),
    hydrate,
    confirm,
    endpointFor,
    providerFor,
    selected,
    active,
    select,
    activate,
    restore,
  };
}
export class WorkspaceIsolationSelection extends Context.Service<
  WorkspaceIsolationSelection,
  ReturnType<typeof makeWorkspaceIsolationSelection>
>()("@bigbud/server/workspace-access/WorkspaceIsolationSelection") {}
export const WorkspaceIsolationSelectionLive = Layer.effect(
  WorkspaceIsolationSelection,
  Effect.gen(function* () {
    const selection = makeWorkspaceIsolationSelection();
    yield* selection.hydrate(yield* SqlClient.SqlClient).pipe(Effect.orDie);
    return selection;
  }),
);
