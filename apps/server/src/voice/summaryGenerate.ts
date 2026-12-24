import type { ServerSettings } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { normalizeModelSlug } from "@bigbud/shared/model";
import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import { awaitSummary, isPlainSummary } from "./summary.ts";
import { summaryRoute, summaryRouteIdentity } from "./summaryGenerate.routes.ts";

/** Resolve credentials only. Never submit the reply or probe a model during turn dispatch. */
export async function captureSummaryRoute(
  selection: ModelSelection,
  providers: ServerSettings["providers"],
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const route = await summaryRoute(selection, providers, signal, process.env);
    return signal.aborted ? null : summaryRouteIdentity(route);
  } catch {
    return null;
  }
}

function matchesModel({ provider, model }: ModelSelection, actual: unknown) {
  if (actual === model) return true;
  // Require both an exact base name and a repository-verified provider alias.
  // Family shorthand alone can conflate distinct releases (e.g. multiple Opus models).
  return (
    provider === "claudeAgent" &&
    typeof actual === "string" &&
    /^(.*)-\d{8}$/.exec(actual)?.[1] === model &&
    normalizeModelSlug(actual, provider) === normalizeModelSlug(model, provider)
  );
}

interface Services {
  readonly settings: Pick<ServerSettingsShape, "currentSnapshot">;
  readonly getProviders: () => Promise<ReadonlyArray<ServerProvider>>;
  readonly request?: (url: string, options: RequestInit) => Promise<Response>;
  readonly env?: NodeJS.ProcessEnv;
}

function admitted(selection: ModelSelection, provider: ServerProvider) {
  const extra = provider.usageLimits?.extraUsage;
  if (
    provider.provider !== selection.provider ||
    !provider.enabled ||
    !provider.installed ||
    provider.status !== "ready" ||
    provider.initialProbeComplete === false ||
    provider.auth.status !== "authenticated" ||
    provider.auth.type !== (selection.provider === "cliProxy" ? "local-config" : "apiKey") ||
    provider.usageLimits?.windows.some(
      (window) =>
        window.utilization >= 100 && !(window.resetAt && Date.parse(window.resetAt) <= Date.now()),
    ) ||
    (extra?.utilization ?? 0) >= 100 ||
    (extra?.enabled &&
      extra.monthlyLimit !== undefined &&
      extra.usedCredits !== undefined &&
      extra.usedCredits >= extra.monthlyLimit)
  )
    return false;
  return provider.models.some(
    (candidate) =>
      candidate.slug === selection.model &&
      candidate.availability !== "requires-setup" &&
      !candidate.contributorTraining,
  );
}

async function readSummary(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Unavailable response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16 * 1024) throw new Error("Oversized response");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

/** A verified origin is required. No thread/session, agent harness, provider activation or fallback. */
export function createSummaryGenerator({
  settings,
  getProviders,
  request = fetch,
  env = process.env,
}: Services) {
  let busy = false;
  return async (
    selection: ModelSelection,
    text: string,
    signal: AbortSignal,
    expectedIdentity: string | null,
  ): Promise<string> => {
    const unavailable = new Error("Spoken summary unavailable");
    if (
      !expectedIdentity ||
      busy ||
      signal.aborted ||
      !text.trim() ||
      Buffer.byteLength(text) > 32 * 1024 ||
      !selection.model.trim() ||
      /^(auto|default)$/i.test(selection.model)
    )
      throw unavailable;
    busy = true;
    const timeoutMs = 15_000;
    const deadline = performance.now() + timeoutMs;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const generate = async () => {
      const providers = settings.currentSnapshot?.()?.settings.providers;
      if (!providers?.[selection.provider]?.enabled) throw unavailable;
      const current = await getProviders();
      if (!current.some((provider) => admitted(selection, provider))) throw unavailable;
      bounded.throwIfAborted();
      const route = await summaryRoute(selection, providers, bounded, env);
      bounded.throwIfAborted();
      // Compare and send the same resolved route, without a second configuration read.
      if (
        expectedIdentity !== summaryRouteIdentity(route) ||
        performance.now() >= deadline ||
        settings.currentSnapshot?.()?.settings.providers !== providers
      )
        throw unavailable;
      const result = await readSummary(
        await request(route.url, {
          method: "POST",
          redirect: "error",
          signal: bounded,
          headers: { "Content-Type": "application/json", ...route.headers },
          body: route.body(text),
        }),
      );
      bounded.throwIfAborted();
      if (!result || result.error || !matchesModel(selection, result?.model) || result.tool_calls)
        throw unavailable;
      const summary = route.decode(result);
      if (!isPlainSummary(summary)) throw unavailable;
      return summary.trim();
    };
    try {
      return await awaitSummary(bounded, generate);
    } catch {
      // Do not surface credential paths, provider bodies or source text to the caller.
      throw unavailable;
    } finally {
      busy = false;
    }
  };
}
