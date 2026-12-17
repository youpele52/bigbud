import { decisionSchema } from "../../../maintenance/repair/Repair.contract.ts";
import type {
  Options as ClaudeQueryOptions,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ModelSelection, type ProviderSessionStartInput, ThreadId } from "@bigbud/contracts";
import { resolveApiModelId } from "@bigbud/shared/model";
import { Effect, Option } from "effect";

import { ProviderAdapterValidationError, type ProviderAdapterError } from "../../Errors.ts";
import type { ClaudeAdapterLiveOptions, ClaudeQueryRuntime } from "./Adapter.types.ts";
import { buildUserMessage } from "./Adapter.utils.message.ts";

const MAX_PROMPT_CHARS = 32_000;
const MAX_RESULT_CHARS = 4_096;
const assistantText = (message: SDKMessage): string | undefined => {
  // Structured output is an SDK end-turn tool, not an ordinary tool request.
  // Never interpret interim assistant text, even when it happens to be JSON.
  if (message.type !== "result") return undefined;
  if (message.subtype !== "success" || message.structured_output === undefined)
    throw new Error("No structured repair decision.");
  return JSON.stringify(message.structured_output);
};

const toSdkPrompt = async function* (prompt: string): AsyncIterable<SDKUserMessage> {
  yield buildUserMessage({ sdkContent: [{ type: "text", text: prompt }] });
};

export function makeClaudeMaintenanceDecision(input: {
  readonly serverSettingsService: {
    readonly getSettings: Effect.Effect<
      {
        readonly providers: {
          readonly claudeAgent: { readonly enabled: boolean; readonly binaryPath: string };
        };
      },
      Error
    >;
  };
  readonly resolveHarness?: NonNullable<ClaudeAdapterLiveOptions["resolveHarness"]>;
  readonly harness?: ClaudeAdapterLiveOptions["harness"];
  readonly createQuery: NonNullable<ClaudeAdapterLiveOptions["createQuery"]>;
}): (request: {
  readonly repairJobId: string;
  readonly modelSelection: ModelSelection;
  readonly prompt: string;
}) => Effect.Effect<string, ProviderAdapterError> {
  return Effect.fn("runClaudeMaintenanceDecision")(function* (request) {
    if (
      request.modelSelection.provider !== "claudeAgent" ||
      request.prompt.length === 0 ||
      request.prompt.length > MAX_PROMPT_CHARS
    ) {
      return yield* new ProviderAdapterValidationError({
        provider: "claudeAgent",
        operation: "maintenance-decision",
        issue: "Repair decision requires a Claude selection and a bounded private prompt.",
      });
    }
    const settings = yield* input.serverSettingsService.getSettings.pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterValidationError({
            provider: "claudeAgent",
            operation: "maintenance-decision",
            issue: "Claude settings are unavailable for isolated repair.",
          }),
      ),
    );
    if (!settings.providers.claudeAgent.enabled) {
      return yield* new ProviderAdapterValidationError({
        provider: "claudeAgent",
        operation: "maintenance-decision",
        issue: "The selected Claude provider is disabled.",
      });
    }
    const startInput: ProviderSessionStartInput = {
      threadId: ThreadId.makeUnsafe(`maintenance-decision-${crypto.randomUUID()}`),
      provider: "claudeAgent",
      modelSelection: request.modelSelection,
      runtimeMode: "approval-required",
    };
    const harness = input.resolveHarness
      ? yield* input.resolveHarness(startInput)
      : (input.harness ?? { binaryPath: settings.providers.claudeAgent.binaryPath });
    let queryRuntime: ClaudeQueryRuntime | undefined;
    let isolatedCwd: string | undefined;
    const execution = Effect.tryPromise({
      try: async () => {
        isolatedCwd = await mkdtemp(join(tmpdir(), "bigbud-maintenance-empty-"));
        const queryOptions: ClaudeQueryOptions = {
          cwd: isolatedCwd,
          model: resolveApiModelId(request.modelSelection),
          pathToClaudeCodeExecutable: harness.binaryPath,
          settingSources: [],
          tools: [],
          mcpServers: {},
          strictMcpConfig: true,
          plugins: [],
          skills: [],
          persistSession: false,
          enableFileCheckpointing: false,
          maxTurns: 1,
          permissionMode: "dontAsk",
          outputFormat: { type: "json_schema", schema: decisionSchema },
          ...(harness.protectedSettingsEnvironment
            ? { env: { ...process.env, ...harness.protectedSettingsEnvironment } }
            : {}),
        };
        queryRuntime = input.createQuery({
          prompt: toSdkPrompt(request.prompt),
          options: queryOptions,
        });
        let output = "";
        for await (const message of queryRuntime) {
          const next = assistantText(message);
          if (next !== undefined) output = next;
          if (output.length > MAX_RESULT_CHARS)
            throw new Error("Repair decision exceeded output limit.");
        }
        if (output.length === 0) throw new Error("Repair decision returned no structured result.");
        return output;
      },
      catch: () =>
        new ProviderAdapterValidationError({
          provider: "claudeAgent",
          operation: "maintenance-decision",
          issue: "The isolated repair decision failed or returned invalid output.",
        }),
    }).pipe(
      Effect.timeoutOption("3 minutes"),
      Effect.ensuring(
        Effect.tryPromise({
          try: async () => {
            await queryRuntime?.close();
            if (isolatedCwd) await rm(isolatedCwd, { recursive: true, force: true });
          },
          catch: () => undefined,
        }).pipe(Effect.ignore),
      ),
    );
    const output = yield* execution;
    if (Option.isNone(output)) {
      return yield* new ProviderAdapterValidationError({
        provider: "claudeAgent",
        operation: "maintenance-decision",
        issue: "The isolated repair decision timed out.",
      });
    }
    return output.value;
  });
}
