import { codexListings, type ModeListings } from "./providerModeDiscovery.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type {
  ServerProviderModel,
  ServerProviderSkill,
} from "@bigbud/contracts/server/server.providers.ts";
import { readCodexAccountSnapshot, type CodexAccountSnapshot } from "./codexAccount";
import { CodexModelPages } from "./codexAppServer.models.pagination.ts";
import { nonEmptyTrimmed, readArray, readObject } from "./codexAppServer.parse";
import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { normalizeCodexUsageLimits } from "./Layers/Codex/Provider.usageLimits.ts";
import { usageLimitsStatus } from "./providerUsageLimits.ts";
import { killProcessTree } from "../utils/killProcessTree.ts";

interface JsonRpcProbeResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: {
    readonly message?: unknown;
  };
}

export interface CodexDiscoverySnapshot {
  readonly modeListings?: ModeListings;
  readonly account: CodexAccountSnapshot;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly usageLimits?: ServerProviderUsageLimits;
}

function readErrorMessage(response: JsonRpcProbeResponse): string | undefined {
  return typeof response.error?.message === "string" ? response.error.message : undefined;
}

function parseCodexSkillsResult(result: unknown, cwd: string): ReadonlyArray<ServerProviderSkill> {
  const resultRecord = readObject(result);
  const dataBuckets = readArray(resultRecord?.data) ?? [];
  const matchingBucket = dataBuckets.find(
    (value) => nonEmptyTrimmed(readObject(value)?.cwd) === cwd,
  );
  const rawSkills =
    readArray(readObject(matchingBucket)?.skills) ?? readArray(resultRecord?.skills) ?? [];

  return rawSkills.flatMap((value) => {
    const skill = readObject(value);
    const display = readObject(skill?.interface);
    const name = nonEmptyTrimmed(skill?.name);
    const path = nonEmptyTrimmed(skill?.path);
    if (!name || !path) {
      return [];
    }

    return [
      {
        name,
        path,
        enabled: skill?.enabled !== false,
        ...(nonEmptyTrimmed(skill?.description)
          ? { description: nonEmptyTrimmed(skill?.description) }
          : {}),
        ...(nonEmptyTrimmed(skill?.scope) ? { scope: nonEmptyTrimmed(skill?.scope) } : {}),
        ...(nonEmptyTrimmed(display?.displayName)
          ? { displayName: nonEmptyTrimmed(display?.displayName) }
          : {}),
        ...(nonEmptyTrimmed(skill?.shortDescription) || nonEmptyTrimmed(display?.shortDescription)
          ? {
              shortDescription:
                nonEmptyTrimmed(skill?.shortDescription) ??
                nonEmptyTrimmed(display?.shortDescription),
            }
          : {}),
      } satisfies ServerProviderSkill,
    ];
  });
}

export function buildCodexInitializeParams() {
  return {
    clientInfo: {
      name: "bigcode_desktop",
      title: "bigbud Desktop",
      version: "0.1.0",
    },
    capabilities: {
      experimentalApi: true,
    },
  } as const;
}

export function killCodexChildProcess(child: ChildProcessWithoutNullStreams): void {
  killProcessTree(child);
}

export async function probeCodexDiscovery(input: {
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly includeUsageLimits?: boolean;
  readonly usageOnly?: boolean;
}): Promise<CodexDiscoverySnapshot> {
  return await new Promise((resolve, reject) => {
    const child = spawn(input.binaryPath, ["app-server"], {
      env: {
        ...process.env,
        ...(input.homePath ? { CODEX_HOME: input.homePath } : {}),
      },
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const output = readline.createInterface({ input: child.stdout });

    let completed = false;
    let account: CodexAccountSnapshot | undefined;
    let skills: ReadonlyArray<ServerProviderSkill> | undefined = input.usageOnly ? [] : undefined;
    let models: ReadonlyArray<ServerProviderModel> | undefined = input.usageOnly ? [] : undefined;
    const modelPages = new CodexModelPages();
    let enrichmentTimer: ReturnType<typeof setTimeout> | undefined;
    let modelTimer: ReturnType<typeof setTimeout> | undefined;
    let usageTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingModes = new Set(input.usageOnly ? [] : [6, 7]);
    let modes: unknown;
    let profiles: unknown;
    let usageComplete = !input.includeUsageLimits;
    let usageLimits: ServerProviderUsageLimits | undefined;

    const cleanup = () => {
      clearTimeout(enrichmentTimer);
      clearTimeout(modelTimer);
      clearTimeout(usageTimer);
      input.signal?.removeEventListener("abort", onAbort);
      output.removeAllListeners();
      output.close();
      child.removeAllListeners();
      if (!child.killed) {
        killCodexChildProcess(child);
      }
    };

    const finish = (callback: () => void) => {
      if (completed) return;
      completed = true;
      cleanup();
      callback();
    };

    const fail = (error: unknown) =>
      finish(() =>
        reject(
          error instanceof Error
            ? error
            : new Error(`Codex discovery probe failed: ${String(error)}.`),
        ),
      );

    const maybeResolve = () => {
      if (
        pendingModes.size ||
        !account ||
        skills === undefined ||
        models === undefined ||
        !usageComplete
      ) {
        return;
      }
      const resolvedAccount = account;
      const resolvedSkills = skills;
      const resolvedModels = models;
      finish(() =>
        resolve({
          account: resolvedAccount,
          skills: resolvedSkills,
          models: resolvedModels,
          ...(modes || profiles ? { modeListings: codexListings(modes, profiles) } : {}),
          ...(usageLimits ? { usageLimits } : {}),
        }),
      );
    };

    const resolveAvailableModels = () => {
      if (models === undefined) return;
      pendingModes.clear();
      account ??= readCodexAccountSnapshot(undefined);
      skills ??= [];
      if (!usageComplete && account.type !== "chatgpt") {
        usageComplete = true;
        usageLimits = usageLimitsStatus(
          "codex-app-server",
          new Date().toISOString(),
          "unavailable",
        );
      }
      maybeResolve();
    };
    const onAbort = () => fail(new Error("Codex discovery probe aborted."));

    if (input.signal?.aborted) {
      fail(new Error("Codex discovery probe aborted."));
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });
    // Drain diagnostics so a noisy subprocess cannot block its JSON-RPC output.
    child.stderr.resume();

    const writeMessage = (message: unknown) => {
      if (!child.stdin.writable) {
        fail(new Error("Cannot write to codex app-server stdin."));
        return;
      }

      child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (error) fail(error);
      });
    };

    output.on("line", (line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        fail(new Error("Received invalid JSON from codex app-server during discovery probe."));
        return;
      }

      if (!parsed || typeof parsed !== "object") {
        return;
      }

      const response = parsed as JsonRpcProbeResponse;
      if (response.id === 1) {
        const errorMessage = readErrorMessage(response);
        if (errorMessage) {
          fail(new Error(`initialize failed: ${errorMessage}`));
          return;
        }

        writeMessage({ method: "initialized" });
        if (!input.usageOnly) {
          modelTimer = setTimeout(
            () => fail(new Error("Codex model/list exceeded its total deadline.")),
            5000,
          );
          writeMessage({ id: 2, method: "model/list", params: { cursor: null, limit: 100 } });
          writeMessage({ id: 6, method: "collaborationMode/list", params: {} });
          writeMessage({ id: 7, method: "permissionProfile/list", params: { cwd: input.cwd } });
          writeMessage({ id: 3, method: "skills/list", params: { cwds: [input.cwd] } });
        }
        writeMessage({ id: 4, method: "account/read", params: {} });
        return;
      }

      if (response.id === 6 || response.id === 7) {
        if (response.id === 6) modes = response.result;
        else profiles = response.result;
        pendingModes.delete(response.id);
        maybeResolve();
        return;
      }
      if (response.id === 2) {
        const errorMessage = readErrorMessage(response);
        if (errorMessage) {
          fail(new Error(`model/list failed: ${errorMessage}`));
          return;
        }

        try {
          const page = modelPages.append(response.result);
          if (page.nextCursor !== null) {
            writeMessage({
              id: 2,
              method: "model/list",
              params: { cursor: page.nextCursor, limit: 100 },
            });
            return;
          }
          models = page.models;
          clearTimeout(modelTimer);
        } catch (error) {
          fail(error);
          return;
        }
        maybeResolve();
        if (!completed) enrichmentTimer = setTimeout(resolveAvailableModels, 500);
        return;
      }

      if (response.id === 3) {
        const errorMessage = readErrorMessage(response);
        skills = errorMessage ? [] : parseCodexSkillsResult(response.result, input.cwd);
        maybeResolve();
        return;
      }

      if (response.id === 4) {
        const errorMessage = readErrorMessage(response);
        if (errorMessage) {
          account = readCodexAccountSnapshot(undefined);
          usageComplete = true;
          if (input.includeUsageLimits)
            usageLimits = usageLimitsStatus(
              "codex-app-server",
              new Date().toISOString(),
              "unavailable",
            );
          maybeResolve();
          return;
        }

        account = readCodexAccountSnapshot(response.result);
        if (input.includeUsageLimits && account.type === "chatgpt") {
          writeMessage({ id: 5, method: "account/rateLimits/read" });
          usageTimer = setTimeout(() => {
            usageComplete = true;
            usageLimits = usageLimitsStatus("codex-app-server", new Date().toISOString(), "error");
            maybeResolve();
          }, 5_000);
        } else {
          usageComplete = true;
          if (input.includeUsageLimits)
            usageLimits = usageLimitsStatus(
              "codex-app-server",
              new Date().toISOString(),
              "unavailable",
            );
        }
        maybeResolve();
        return;
      }

      if (response.id === 5 && input.includeUsageLimits) {
        clearTimeout(usageTimer);
        usageComplete = true;
        const checkedAt = new Date().toISOString();
        try {
          usageLimits = response.error
            ? usageLimitsStatus(
                "codex-app-server",
                checkedAt,
                /authentication required|method not found/i.test(readErrorMessage(response) ?? "")
                  ? "unavailable"
                  : "error",
              )
            : normalizeCodexUsageLimits(response.result, checkedAt);
        } catch {
          usageLimits = usageLimitsStatus("codex-app-server", checkedAt, "error");
        }
        maybeResolve();
      }
    });

    child.once("error", fail);
    child.stdin.on("error", fail);
    child.once("exit", (code, signal) => {
      if (completed) return;
      if (models !== undefined) {
        if (!usageComplete) {
          usageComplete = true;
          usageLimits = usageLimitsStatus("codex-app-server", new Date().toISOString(), "error");
        }
        resolveAvailableModels();
        return;
      }
      fail(
        new Error(
          `codex app-server exited before probe completed (code=${code ?? "null"}, signal=${signal ?? "null"}).`,
        ),
      );
    });

    writeMessage({
      id: 1,
      method: "initialize",
      params: buildCodexInitializeParams(),
    });
  });
}
