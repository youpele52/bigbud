import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import type { SummaryTurn } from "./cleanupChannel.ts";
import type { SummaryFallback } from "./summaryRoute.ts";
import { captureSummaryRoute } from "./summaryGenerate.ts";
import { cliProxySummaryIdentity } from "./summaryGenerate.routes.ts";

// Receipts belong to one desktop backend. Keep no reply, endpoint or credentials,
// and never make normal chat dispatch wait for voice I/O.
type Scope = Pick<ServerSettingsShape, "currentSnapshot">;
type CaptureLocal = (selection: ModelSelection, signal: AbortSignal) => Promise<string | null>;
type Identity = { api: string } | { local: string };
interface Receipt {
  selection: ModelSelection;
  identity: Promise<Identity | null>;
}
interface Store {
  captureLocal: CaptureLocal | undefined;
  gateways: Map<string, string>;
  turns: Map<string, Receipt>;
}
const stores = new WeakMap<Scope, Store>();
function remember<T>(entries: Map<string, T>, key: string, value: T) {
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > 256) entries.delete(entries.keys().next().value!);
}
const key = (turn: SummaryTurn) => JSON.stringify([turn.threadId, turn.sessionEpoch, turn.turnId]);

const gatewayKey = (threadId: string, epoch: number) => JSON.stringify([threadId, epoch]);

// Use the protected environment's recipient, not a later reading of config.yaml.
export function pinVoiceGateway(
  scope: Scope,
  threadId: string,
  sessionEpoch: number,
  baseUrl: URL,
  apiKey: string,
) {
  const store = stores.get(scope);
  if (store)
    remember(
      store.gateways,
      gatewayKey(threadId, sessionEpoch),
      cliProxySummaryIdentity(baseUrl, apiKey),
    );
}

export function captureVoiceDispatch(
  scope: Scope,
  session: ProviderSession | undefined,
  selection: ModelSelection,
  sessionEpoch: number,
) {
  const store = stores.get(scope);
  if (
    !store ||
    !session ||
    session.provider !== selection.provider ||
    (session.providerRuntimeExecutionTargetId ?? session.executionTargetId ?? "local") !==
      "local" ||
    (session.sessionEpoch !== undefined && session.sessionEpoch !== sessionEpoch) ||
    !["cliProxy", "codex", "claudeAgent"].includes(selection.provider)
  )
    return;
  const providers = scope.currentSnapshot?.()?.settings.providers;
  if (!providers?.[selection.provider].enabled) return;
  const threadId = session.threadId;
  const signal = AbortSignal.timeout(1000);
  const capture = async (): Promise<Identity | null> => {
    const api =
      selection.provider === "cliProxy"
        ? store.gateways.get(gatewayKey(threadId, sessionEpoch))
        : await captureSummaryRoute(selection, providers, signal);
    if (api) return { api };
    if (selection.provider !== "codex" || signal.aborted) return null;
    const local = await store.captureLocal?.(selection, signal);
    return local && !signal.aborted ? { local } : null;
  };
  const identity = capture().catch(() => null);
  return (turnId: string) =>
    remember(store.turns, key({ threadId, sessionEpoch, turnId }), { selection, identity });
}

export function bindVoiceDispatch(
  scope: Scope,
  resolve: SummaryFallback["resolve"],
  generate: (
    selection: ModelSelection,
    text: string,
    signal: AbortSignal,
    identity: string,
  ) => Promise<string>,
  captureLocal?: CaptureLocal,
) {
  const store: Store = { captureLocal, gateways: new Map(), turns: new Map() };
  stores.set(scope, store);
  // Bind the proof to this exact resolution, not a second lookup by reusable turn ID.
  const proofs = new WeakMap<ModelSelection, Identity>();
  const fallback: SummaryFallback = {
    async resolve(input) {
      const id = key(input);
      const receipt = store.turns.get(id);
      if (!receipt) return null;
      const identity = await receipt.identity;
      if (!identity) return null;
      const origin = await resolve(input);
      if (
        origin?.provider !== receipt.selection.provider ||
        origin.model !== receipt.selection.model ||
        store.turns.get(id) !== receipt
      )
        return null;
      // Consume before either local or billable generation, including across windows.
      store.turns.delete(id);
      // Preserve the exact dispatch options used to fingerprint an inherited local model.
      const selection = Object.freeze({ ...receipt.selection });
      proofs.set(selection, identity);
      return selection;
    },
    localFingerprint(selection) {
      const proof = proofs.get(selection);
      return proof && "local" in proof ? proof.local : null;
    },
    async generate(selection, text, signal) {
      const proof = proofs.get(selection);
      proofs.delete(selection);
      signal.throwIfAborted();
      if (!proof || !("api" in proof) || stores.get(scope) !== store)
        throw new Error("Unverified summary route");
      return generate(selection, text, signal, proof.api);
    },
  };
  return {
    fallback,
    close: () => {
      stores.delete(scope);
      store.turns.clear();
      store.gateways.clear();
    },
  };
}
