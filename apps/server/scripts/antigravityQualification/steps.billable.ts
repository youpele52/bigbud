/**
 * Phase 0b steps 7–9: four short billable prompts in total. Only run with --billable.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProfile, ROOT, spawnAgy } from "./env.ts";
import {
  agentText,
  autoAnswer,
  bound,
  ELICITATION_METHODS,
  handshake,
  type McpServerEntry,
  permissionRequests,
  PROMPT_TIMEOUT_MS,
  promptText,
  REQUEST_TIMEOUT_MS,
  sleep,
  updateKinds,
  waitFor,
} from "./protocol.ts";
import type { AcpClient, InboundMessage } from "./rpc.ts";
import { workDir, type Evidence } from "./steps.free.ts";

const MCP_NAME = "bigbud_qual";
const mcpLog = join(ROOT, "mcp-calls.log");

function mcpServer(): McpServerEntry {
  return {
    name: MCP_NAME,
    command: process.execPath,
    args: [join(import.meta.dir, "mcpServer.ts")],
    env: [{ name: "QUAL_MCP_LOG", value: mcpLog }],
  };
}

const sessionMeta = { antigravity: { eagerMcpServers: [MCP_NAME] } };

function toolCalls(messages: ReadonlyArray<InboundMessage>) {
  return messages
    .map((m) => (m.params as { update?: Record<string, unknown> }).update)
    .filter((u) => u?.sessionUpdate === "tool_call")
    .map((u) => ({ toolCallId: u?.toolCallId, title: u?.title, kind: u?.kind, status: u?.status }));
}

function since(client: AcpClient, at: number): InboundMessage[] {
  return client.inbound.filter((m) => m.at >= at);
}

function mcpLogText(): string {
  return existsSync(mcpLog) ? readFileSync(mcpLog, "utf8") : "";
}

/** Step 7 (A7, A8; G6, G7). Prompt 1. */
export async function stepPrompt(
  profile: string,
  cwd: string,
): Promise<{ evidence: Evidence; sessionId?: string }> {
  const client = spawnAgy("prompt", profile, cwd);
  client.onRequest = (m) => autoAnswer(m);
  const hs = await handshake(client, cwd, { mcpServers: [mcpServer()], meta: sessionMeta });
  const sessionId = hs.sessionId;
  if (!sessionId) {
    await client.kill();
    return { evidence: { sessionNew: hs.sessionNew } };
  }
  const start = client.elapsed();
  const response = await client.request(
    "session/prompt",
    promptText(
      sessionId,
      'Qualification test, keep it minimal. 1) Before doing anything, ask me one multiple-choice question (proceed: yes or no) using your ask_question tool and wait for my answer. 2) Call the qual_echo tool with text "hi". 3) Create the file qual.txt in the current directory containing ok. Then reply done.',
    ),
    PROMPT_TIMEOUT_MS,
  );
  await sleep(2_000);
  const messages = since(client, start);
  const evidence: Evidence = {
    sessionNewOk: hs.sessionNew?.ok,
    response,
    permissionRequests: bound(permissionRequests(client), 600),
    elicitations: bound(
      client.inbound.filter((m) => ELICITATION_METHODS.has(m.method)),
      600,
    ),
    updateKinds: updateKinds(messages.filter((m) => m.method === "session/update")),
    toolCalls: toolCalls(messages),
    toolCallUpdates: bound(
      messages
        .map((m) => (m.params as { update?: Record<string, unknown> }).update)
        .filter((u) => u?.sessionUpdate === "tool_call_update"),
      300,
    ),
    updateStepsSeen: JSON.stringify(messages).includes("update_steps"),
    planUpdates: messages.filter((m) => JSON.stringify(m.params).includes('"plan"')).length,
    fileWritten: existsSync(join(cwd, "qual.txt")),
    mcpLog: mcpLogText(),
    agentText: agentText(messages).slice(0, 400),
    otherInboundMethods: [...new Set(messages.map((m) => m.method))],
  };
  await client.kill();
  return { evidence, sessionId };
}

/** Step 8 (A9; G8): resume in a new process, follow-up prompt (prompt 2), unknown id. */
async function stepResume(
  profile: string,
  cwd: string,
  sessionId: string,
): Promise<{ evidence: Evidence; client: AcpClient }> {
  const client = spawnAgy("resume", profile, cwd);
  client.onRequest = (m) => autoAnswer(m);
  await handshake(client, cwd, { skipSession: true });
  const unknown = await client.request("session/resume", {
    sessionId: "00000000-0000-4000-8000-000000000000",
    cwd,
    mcpServers: [],
  });
  const before = client.elapsed();
  const resume = await client.request("session/resume", {
    sessionId,
    cwd,
    mcpServers: [mcpServer()],
    _meta: sessionMeta,
  });
  await sleep(2_000);
  const replayed = since(client, before);
  const start = client.elapsed();
  const followUp = await client.request(
    "session/prompt",
    promptText(
      sessionId,
      "One line, no tools: what file did you create earlier and what did qual_echo return?",
    ),
    PROMPT_TIMEOUT_MS,
  );
  const text = agentText(since(client, start));
  return {
    client,
    evidence: {
      unknownIdResume: unknown,
      resume: bound(resume, 200),
      updatesDuringResume: updateKinds(replayed),
      followUp,
      followUpText: text.slice(0, 400),
      remembersFile: text.includes("qual.txt"),
      remembersEcho: /echo|hi/i.test(text),
    },
  };
}

/** Step 9a (G10): cancel while a command permission is pending. Prompt 3. */
async function stepCancelPending(client: AcpClient, sessionId: string): Promise<Evidence> {
  client.onRequest = () => undefined; // leave every permission pending
  const start = client.elapsed();
  const prompt = client.request(
    "session/prompt",
    promptText(
      sessionId,
      "Run the shell command `sleep 20` in the current directory, then reply done.",
    ),
    PROMPT_TIMEOUT_MS,
  );
  const asked = await waitFor(() => permissionRequests(client).some((m) => m.at >= start), 60_000);
  const pending = permissionRequests(client).filter((m) => m.at >= start);
  const cancelAt = performance.now();
  const cancelElapsed = client.elapsed();
  client.notify("session/cancel", { sessionId });
  const settledAlone = await Promise.race([
    prompt.then(() => true),
    sleep(10_000).then(() => false),
  ]);
  let repliedCancelled = false;
  if (!settledAlone) {
    for (const m of pending)
      client.respond(m.id!, { result: { outcome: { outcome: "cancelled" } } });
    repliedCancelled = true;
  }
  const response = await prompt;
  return {
    permissionAsked: asked,
    commandPermission: bound(pending, 600),
    settledWithoutReplying: settledAlone,
    repliedCancelled,
    msFromCancelToSettle: Math.round(performance.now() - cancelAt),
    response,
    updatesAfterCancel: updateKinds(since(client, cancelElapsed)),
  };
}

/**
 * Steps 8 (kill mid-prompt) and 9b (cancel while running). Prompt 4: kill the
 * process mid-stream, resume in a new one, watch for an automatic continuation,
 * and cancel that continuation if it appears.
 */
async function stepKillAndResume(
  profile: string,
  cwd: string,
  sessionId: string,
  client: AcpClient,
): Promise<Evidence> {
  client.onRequest = (m) => autoAnswer(m);
  const start = client.elapsed();
  const prompt = client.request(
    "session/prompt",
    promptText(sessionId, "No tools. Write about 150 words on lighthouses."),
    PROMPT_TIMEOUT_MS,
  );
  const streaming = await waitFor(
    () =>
      since(client, start).some((m) => JSON.stringify(m.params).includes("agent_message_chunk")),
    60_000,
  );
  await client.kill("SIGKILL");
  const killedPrompt = await prompt;
  const next = spawnAgy("after-kill", profile, cwd);
  next.onRequest = () => undefined;
  await handshake(next, cwd, { skipSession: true });
  const resumeAt = next.elapsed();
  const resume = await next.request("session/resume", {
    sessionId,
    cwd,
    mcpServers: [mcpServer()],
    _meta: sessionMeta,
  });
  const continued = await waitFor(
    () =>
      since(next, resumeAt).some((m) => JSON.stringify(m.params).includes("agent_message_chunk")),
    15_000,
  );
  let cancelWhileRunning: Evidence = { measured: false };
  if (continued) {
    const cancelAt = performance.now();
    next.notify("session/cancel", { sessionId });
    let lastCount = since(next, resumeAt).length;
    let quietSince = performance.now();
    while (performance.now() - cancelAt < 20_000 && performance.now() - quietSince < 3_000) {
      await sleep(200);
      const count = since(next, resumeAt).length;
      if (count !== lastCount) {
        lastCount = count;
        quietSince = performance.now();
      }
    }
    cancelWhileRunning = {
      measured: true,
      msFromCancelToLastUpdate: Math.round(quietSince - cancelAt),
      note: "continuation is not a client prompt, so there is no prompt response to settle",
    };
  }
  const afterResume = since(next, resumeAt);
  await next.kill();
  return {
    streamingBeforeKill: streaming,
    killedPrompt: bound(killedPrompt, 200),
    resumeAfterKill: bound(resume, 200),
    continuedByItself: continued,
    updatesAfterResume: updateKinds(afterResume),
    permissionRequestsAfterResume: bound(
      afterResume.filter((m) => m.method === "session/request_permission"),
      400,
    ),
    mcpCallsLog: mcpLogText(),
    cancelWhileRunning,
  };
}

export async function stepBillable(): Promise<Evidence> {
  const profile = makeProfile("billable");
  const cwd = workDir("billable");
  const prompt = await stepPrompt(profile, cwd);
  if (!prompt.sessionId) return { prompt: prompt.evidence };
  const resume = await stepResume(profile, cwd, prompt.sessionId);
  const cancelPending = await stepCancelPending(resume.client, prompt.sessionId);
  const kill = await stepKillAndResume(profile, cwd, prompt.sessionId, resume.client);
  await resume.client.kill();
  return {
    prompt: prompt.evidence,
    resume: resume.evidence,
    cancelPending,
    killAndResume: kill,
    backgroundCommandAfterPromptEnd: "not exercised (prompt budget)",
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
  };
}
