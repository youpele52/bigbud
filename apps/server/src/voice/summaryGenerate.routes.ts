import { createHmac, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { ServerSettings } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import { resolveCliProxyConfig } from "../provider/Layers/CliProxy/config.ts";
import { outputTokens, summaryInstructions } from "./summary.ts";

export interface SummaryRoute {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: (text: string) => string;
  readonly decode: (response: Record<string, unknown>) => unknown;
}

// Process-local by design: a restart invalidates earlier dispatch receipts.
const identityKey = randomBytes(32);

export function summaryRouteIdentity({ url, headers }: Pick<SummaryRoute, "url" | "headers">) {
  return createHmac("sha256", identityKey)
    .update(JSON.stringify([url, headers.Authorization, headers["x-api-key"]]))
    .digest("hex");
}

function proxyEndpoint(baseUrl: URL, apiKey: string) {
  return {
    url: new URL("/v1/messages", baseUrl).href,
    headers: { Authorization: `Bearer ${apiKey}` },
  };
}

export function cliProxySummaryIdentity(baseUrl: URL, apiKey: string): string {
  return summaryRouteIdentity(proxyEndpoint(baseUrl, apiKey));
}

async function readFile(path: string, signal: AbortSignal) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("Invalid provider file");
    return await file.readFile({ encoding: "utf8", signal });
  } finally {
    await file.close();
  }
}

// Only accept a narrow subset of Codex configuration. Never guess the endpoint of a
// profile, custom provider, OSS model, escaped TOML key or multiline value.
function standardCodexConfig(config: string) {
  return config.split("\n").every((line) => {
    const entry = line.trim();
    return (
      !entry ||
      entry.startsWith("#") ||
      /^model_provider\s*=\s*(?:"openai"|'openai')\s*(?:#.*)?$/.test(entry) ||
      /^(?:model|model_reasoning_effort|personality|approval_policy|sandbox_mode|trust_level)\s*=\s*["'][\w.-]+["']\s*(?:#.*)?$/.test(
        entry,
      ) ||
      /^\[projects\.(?:"[^"\n]+"|'[^'\n]+')\]\s*(?:#.*)?$/.test(entry)
    );
  });
}

async function codexKey(homePath: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const home = homePath || env.CODEX_HOME || join(homedir(), ".codex");
  if (
    !isAbsolute(home) ||
    env.OPENAI_BASE_URL ||
    env.OPENAI_API_BASE ||
    env.CODEX_OSS_BASE_URL ||
    env.CODEX_OSS_PORT ||
    env.OLLAMA_HOST ||
    env.CODEX_API_KEY ||
    env.CODEX_PROFILE
  )
    throw new Error("Ambiguous Codex route");
  const auth = JSON.parse(await readFile(join(home, "auth.json"), signal));
  const key = auth?.OPENAI_API_KEY;
  if (
    auth?.auth_mode !== "apikey" ||
    auth.tokens ||
    typeof key !== "string" ||
    !key.trim() ||
    (env.OPENAI_API_KEY && env.OPENAI_API_KEY !== key)
  )
    throw new Error("Codex API key unavailable");
  const config = await readFile(join(home, "config.toml"), signal).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    },
  );
  if (!standardCodexConfig(config)) throw new Error("Custom Codex configuration");
  return key;
}

function decodeResponses(reply: Record<string, unknown>) {
  const items = reply.output;
  if (reply.status !== "completed" || reply.incomplete_details || !Array.isArray(items)) return;
  const messages = items.filter((item) => item?.type !== "reasoning");
  const message = messages[0];
  if (
    messages.length !== 1 ||
    message?.type !== "message" ||
    message.role !== "assistant" ||
    message.status !== "completed" ||
    !Array.isArray(message.content) ||
    message.content.length !== 1 ||
    message.content[0]?.type !== "output_text"
  )
    return;
  return message.content[0].text;
}

function decodeMessages(reply: Record<string, unknown>) {
  const content = reply.content;
  if (
    reply.type !== "message" ||
    reply.role !== "assistant" ||
    reply.stop_reason !== "end_turn" ||
    !Array.isArray(content) ||
    content.length !== 1 ||
    content[0]?.type !== "text"
  )
    return;
  return content[0].text;
}

export async function summaryRoute(
  { provider, model }: ModelSelection,
  providers: ServerSettings["providers"],
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
): Promise<SummaryRoute> {
  signal.throwIfAborted();
  if (!providers[provider]?.enabled || !model.trim() || /^(auto|default)$/i.test(model))
    throw new Error("Unavailable route");
  if (provider === "codex") {
    const key = await codexKey(providers.codex.homePath, env, signal);
    return {
      url: "https://api.openai.com/v1/responses",
      headers: { Authorization: `Bearer ${key}` },
      body: (text) =>
        JSON.stringify({
          model,
          instructions: summaryInstructions,
          input: JSON.stringify({ reply: text }),
          store: false,
          stream: false,
          tools: [],
          tool_choice: "none",
          max_output_tokens: outputTokens,
        }),
      decode: decodeResponses,
    };
  }
  let url: string;
  const headers: Record<string, string> = { "anthropic-version": "2023-06-01" };
  if (provider === "cliProxy") {
    const path = providers.cliProxy.configPath;
    if (path && !isAbsolute(path)) throw new Error("Relative gateway path");
    const config = resolveCliProxyConfig(path || undefined, {
      exists: (candidate) => {
        // Do not even read an opportunistically discovered workspace config.
        if (!path && candidate === resolve("config.yaml")) return false;
        if (!existsSync(candidate)) return false;
        const info = statSync(candidate);
        if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid gateway config");
        return true;
      },
    });
    const endpoint = proxyEndpoint(config.baseUrl, config.apiKey);
    url = endpoint.url;
    headers.Authorization = endpoint.headers.Authorization;
  } else if (
    provider === "claudeAgent" &&
    env.ANTHROPIC_API_KEY &&
    !env.ANTHROPIC_BASE_URL &&
    !env.ANTHROPIC_AUTH_TOKEN &&
    !env.ANTHROPIC_CUSTOM_HEADERS &&
    !env.CLAUDE_CODE_OAUTH_TOKEN &&
    !Object.keys(env).some((name) => name.startsWith("CLAUDE_CODE_USE_") && env[name] !== "0")
  ) {
    url = "https://api.anthropic.com/v1/messages";
    headers["x-api-key"] = env.ANTHROPIC_API_KEY;
  } else throw new Error("No isolated summary route");
  return {
    url,
    headers,
    body: (text) =>
      JSON.stringify({
        model,
        system: summaryInstructions,
        max_tokens: outputTokens,
        stream: false,
        messages: [{ role: "user", content: JSON.stringify({ reply: text }) }],
      }),
    decode: decodeMessages,
  };
}
