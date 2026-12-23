import { randomUUID } from "node:crypto";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { copilotSdk } from "./copilotSdk.lazy.ts";
import { openPrivateCopilot } from "./Adapter.destination.sandbox.ts";
import { copilotTurnFence } from "./Adapter.destination.fence.ts";
import type { IsolatedCopilotRuntime } from "./Adapter.destination.ts";

/** The loopback model endpoint's BYOK provider name; never a Copilot API model. */
const PRIVATE_PROVIDER = "bigbud-private";

interface TurnOptions {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly binary: string;
  readonly model: string;
  readonly prompt: string;
  readonly runtime: IsolatedCopilotRuntime;
  readonly workspace: WorkspaceTurnValue | null;
  readonly current: () => boolean;
}

export interface PrivateResult {
  state: "completed" | "interrupted" | "failed";
  message?: { id: string; text: string };
}

/** Never renew a stale session or resend. A fresh process, private SDK callback
 * surface and session ID exist only for this single acknowledged user prompt. */
export function privateCopilotTurn(options: TurnOptions) {
  const sessionId = randomUUID();
  const result = Promise.withResolvers<PrivateResult>();
  const started = Promise.withResolvers<string>();
  const fence = copilotTurnFence({ ...options, sessionId });
  const lifetime = options.workspace?.admission.signal;
  let terminal = false;
  let message: PrivateResult["message"];
  let unsubscribe: (() => void) | undefined;
  let host: Awaited<ReturnType<typeof openPrivateCopilot>> | undefined;
  function finish(state: PrivateResult["state"]) {
    if (terminal) return;
    terminal = true;
    clearTimeout(deadline);
    lifetime?.removeEventListener("abort", interrupt);
    unsubscribe?.();
    fence.retire();
    started.reject(new Error("Private Copilot send was not acknowledged."));
    result.resolve({ state, ...(message && state === "completed" ? { message } : {}) });
    void host?.close().catch(() => undefined);
  }
  const interrupt = () => finish("interrupted");
  const deadline = setTimeout(() => finish("failed"), 300000);
  lifetime?.addEventListener("abort", interrupt, { once: true });
  const done = (async (): Promise<PrivateResult> => {
    try {
      host = await openPrivateCopilot(options.binary, options.cwd, options.runtime.endpoint);
      if (terminal || !options.current() || lifetime?.aborted) throw new Error("Stale session.");
      const tools = fence.specs.map((spec) =>
        copilotSdk().defineTool(spec.name, {
          description: spec.description,
          parameters: spec.inputSchema,
          defer: "never",
          handler: (args, ctx) => fence.invoke(spec.name, args, ctx),
        }),
      );
      const session = await host.client.createSession({
        sessionId,
        // The unqualified id resolves through defaultProvider, which requires CAPI models off.
        model: options.model,
        inference: {
          defaultProvider: PRIVATE_PROVIDER,
          providers: [
            {
              name: PRIVATE_PROVIDER,
              type: "openai",
              baseUrl: options.runtime.endpoint,
              wireApi: "completions",
            },
          ],
          models: [{ id: options.model, provider: PRIVATE_PROVIDER }],
        },
        github: { capi: { enabled: false } },
        workingDirectory: host.state,
        tools: { definitions: tools, availableTools: tools.map((tool) => tool.name) },
        enableConfigDiscovery: false,
        hooks: { enableRepositoryHooks: false },
        git: { enableHostGitOperations: false },
        state: { enableCrossSessionStore: false, infiniteSessions: { enabled: false } },
        skills: { enabled: false },
        instructions: { onDemandDiscovery: false },
        permissions: { onRequest: fence.permission },
      });
      if (terminal || !options.current() || session.sessionId !== sessionId)
        throw new Error("Unexpected private session.");
      unsubscribe = session.on((event) => {
        if (terminal) return;
        try {
          fence.observe(event);
          if (event.type === "assistant.message" && event.data.content) {
            message = { id: event.data.messageId, text: event.data.content };
          }
          if (event.type === "session.idle")
            finish(event.data.aborted ? "interrupted" : "completed");
          if (event.type === "session.error") finish("failed");
          if (event.type === "abort") interrupt();
        } catch {
          finish("failed");
        }
      });
      const ack = await session.send({ prompt: options.prompt, mode: "enqueue" });
      fence.acknowledge(ack);
      started.resolve(ack);
    } catch (error) {
      started.reject(error);
      finish("failed");
    }
    const outcome = await result.promise;
    try {
      await host?.close();
    } catch {
      return { state: "failed" };
    }
    return outcome;
  })();
  return { started: started.promise, done, interrupt };
}
