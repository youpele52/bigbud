import { existsSync } from "node:fs";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/settings";
import { getOhMyPiVersion } from "../../provider/Layers/OhMyPi/Cli.ts";
import { spawnOhMyPi, type OhMyPiFrame } from "../../provider/Layers/OhMyPi/RpcProcess.ts";
import { makeOhMyPiBackgroundReview } from "../../provider/Layers/OhMyPi/Background.ts";
import { ohMyPiMetadataIdentity } from "../../provider/Layers/OhMyPi/MetadataIdentity.ts";
import { makeTestSettings } from "../../ws/serverSettings.testing.ts";
import { makeInternalTextGenerationRouter } from "./RoutingTextGeneration.ts";
import { makeOhMyPiTextGeneration } from "./OhMyPiTextGeneration.ts";

vi.mock("../../provider/Layers/OhMyPi/Cli.ts", () => ({ getOhMyPiVersion: vi.fn() }));
vi.mock("../../provider/Layers/OhMyPi/RpcProcess.ts", () => ({ spawnOhMyPi: vi.fn() }));
const modelSelection = { provider: "ohMyPi", subProviderID: "openai", model: "selected" } as const;
const input = {
  cwd: "/private/project",
  modelSelection,
  message: "Repair isolated background text generation",
};
function fixture(
  model = "selected",
  tool = false,
  output?: string,
  baseUrl = "https://api.openai.com/v1",
) {
  const config = DEFAULT_SERVER_SETTINGS.providers;
  const settings = {
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      providers: { ...config, ohMyPi: { ...config.ohMyPi, enabled: true } },
    }),
  };
  const service = makeOhMyPiTextGeneration(settings);
  const review = makeOhMyPiBackgroundReview(settings);
  const close = vi.fn();
  const send = vi.fn();
  const commands: string[] = [];
  vi.mocked(getOhMyPiVersion).mockResolvedValue("19.8.9");
  vi.mocked(spawnOhMyPi)
    .mockClear()
    .mockImplementation(async ({ onFrame }) => ({
      close,
      send,
      request: async (command: OhMyPiFrame) => {
        commands.push(command.type);
        if (command.type === "get_state")
          return {
            isSettled: true,
            model: { provider: "openai", id: model, baseUrl, api: "openai-responses" },
          };
        if (tool && command.type === "prompt") onFrame({ type: "tool_execution_start" }, send);
        if (command.type === "prompt")
          onFrame(
            { type: "prompt_result", id: command.id, status: "completed", sessionSettled: true },
            send,
          );
        if (command.type === "get_last_assistant_text")
          return {
            text:
              output ??
              JSON.stringify({
                title: "Isolate text generation",
                branch: "isolate-generation",
              }),
          };
        return undefined;
      },
    }));
  return { service, close, commands, review };
}
it("uses isolated no-tool RPC for titles and Git, handling results before admission", async () => {
  const { service, close, commands } = fixture();
  expect(await Effect.runPromise(service.generateThreadTitle(input))).toEqual({
    title: "Isolate text generation",
  });
  expect(await Effect.runPromise(service.generateBranchName(input))).toEqual({
    branch: "isolate-generation",
  });
  expect(commands.slice(0, 4)).toEqual([
    "set_auto_retry",
    "set_auto_compaction",
    "get_state",
    "prompt",
  ]);
  for (const [options] of vi.mocked(spawnOhMyPi).mock.calls) {
    expect(options.cwd).not.toBe(input.cwd);
    expect(existsSync(options.cwd)).toBe(false);
    expect(options.args).toEqual(
      expect.arrayContaining([
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--no-context-files",
        "--provider",
        "openai",
        "--model",
        "selected",
      ]),
    );
  }
  expect(close).toHaveBeenCalledTimes(2);
});
it("does not prompt a substituted model", async () => {
  const { service, close, commands } = fixture("other");
  await Effect.runPromise(service.generateThreadTitle(input).pipe(Effect.flip));
  expect(commands).not.toContain("prompt");
  expect(close).toHaveBeenCalledOnce();
});
it("rejects unsupported versions before startup", async () => {
  const { service } = fixture();
  vi.mocked(getOhMyPiVersion).mockResolvedValue("19.8.8");
  await Effect.runPromise(service.generateThreadTitle(input).pipe(Effect.flip));
  expect(spawnOhMyPi).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllEnvs());

async function scheduled(tool = false, baseUrl?: string) {
  vi.stubEnv("OPENAI_API_KEY", "sk-fixture");
  const selection = { ...modelSelection, model: "gpt-5.4" };
  const config = {
    ...DEFAULT_SERVER_SETTINGS.providers.ohMyPi,
    enabled: true,
    binaryPath: process.execPath,
  };
  const identity = (await ohMyPiMetadataIdentity(selection, config, process.env))!;
  const { service, commands, close } = fixture(
    selection.model,
    tool,
    JSON.stringify({ title: "Repair isolated generation", summary: "Repair isolated generation" }),
    baseUrl,
  );
  const router = makeInternalTextGenerationRouter({
    codex: service,
    claude: service,
    cursor: service,
    serverSettingsService: await Effect.runPromise(makeTestSettings(DEFAULT_SERVER_SETTINGS)),
  });
  const metadataAttempt = {
    selection,
    executionTarget: "local",
    providerSettings: { ...DEFAULT_SERVER_SETTINGS.providers, ohMyPi: config },
    accountIdentity: identity.accountIdentity,
    transport: identity.transport,
    beforeDispatch: () =>
      Effect.sync(() => {
        commands.push("fence");
      }),
  };
  return {
    router,
    commands,
    close,
    request: { ...input, metadataAttempt, transcript: "Repair isolated generation" },
  };
}

it.skipIf(process.platform === "win32").each(["title", "summary"])(
  "routes scheduled %s with only the pinned key and a fresh profile",
  async (field) => {
    const { router, request, commands } = await scheduled();
    const result =
      field === "title"
        ? await Effect.runPromise(router.generateThreadTitle(request))
        : await Effect.runPromise(router.generateThreadElevatorSummary(request));
    expect(result).toMatchObject({
      [field]: "Repair isolated generation",
      actualModelSelection: request.metadataAttempt.selection,
    });
    expect(commands.filter((c) => c === "fence" || c === "prompt")).toEqual(["fence", "prompt"]);
    const options = vi.mocked(spawnOhMyPi).mock.calls[0]![0];
    expect(options.env).toEqual({
      HOME: options.cwd,
      TMPDIR: options.cwd,
      XDG_CONFIG_HOME: options.cwd,
      XDG_DATA_HOME: options.cwd,
      XDG_CACHE_HOME: options.cwd,
      OPENAI_API_KEY: "sk-fixture",
    });
    expect(options.args.join(" ")).not.toContain("sk-fixture");
    expect(existsSync(options.cwd)).toBe(false);
  },
);

it.skipIf(process.platform === "win32").each(["key", "endpoint", "transport", "version", "tool"])(
  "fails closed on scheduled %s drift",
  async (scenario) => {
    const { router, commands, close, request } = await scheduled(
      scenario === "tool",
      scenario === "endpoint" ? "https://wrong.invalid" : undefined,
    );
    if (scenario === "key") vi.stubEnv("OPENAI_API_KEY", "sk-rotated");
    if (scenario === "transport") request.metadataAttempt.transport = "wrong";
    if (scenario === "version") vi.mocked(getOhMyPiVersion).mockResolvedValue("19.8.10");
    const error = await Effect.runPromise(router.generateThreadTitle(request).pipe(Effect.flip));
    expect(error.metadataOutcome).toBe(scenario === "tool" ? "uncertain" : "unavailable");
    expect(commands.filter((c) => c === "fence" || c === "prompt")).toEqual(
      scenario === "tool" ? ["fence", "prompt"] : [],
    );
    if (commands.length) expect(close).toHaveBeenCalled();
  },
);

it("returns raw review text up to 24000 characters and rejects larger responses", async () => {
  const raw = "x".repeat(24000);
  const request = { modelSelection, input: "Review this change" };
  expect(await Effect.runPromise(fixture("selected", false, raw).review(request))).toBe(raw);
  const error = await Effect.runPromise(
    fixture("selected", false, raw + "!")
      .review(request)
      .pipe(Effect.flip),
  );
  expect(error.detail).toContain("24000");
});
it("rejects other providers and ambiguous review targets before spawning", async () => {
  const { review } = fixture();
  for (const selection of [
    { ...modelSelection, provider: "pi" as const },
    { ...modelSelection, model: "default" },
    { provider: "ohMyPi" as const, model: "selected" },
  ]) {
    await Effect.runPromise(
      review({ modelSelection: selection, input: "Review" }).pipe(Effect.flip),
    );
  }
  expect(spawnOhMyPi).not.toHaveBeenCalled();
});
