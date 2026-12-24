import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WORKSPACE_ACCESS_METHODS as methods } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { afterEach, expect, it, vi } from "vitest";
import { resetOptionalWsRpcSupportForTests } from "./protocol.optionalRpc";
import { createWorkspaceAccessApi } from "./workspaceAccess";
import type { WsTransport } from "./wsTransport";
import {
  createTransport,
  getSocket,
  MockWebSocket,
  registerTestHooks,
  waitFor,
} from "./wsTransport.test.helpers";

const sockets: MockWebSocket[] = [];
const transports: WsTransport[] = [];
registerTestHooks(sockets, transports);
afterEach(resetOptionalWsRpcSupportForTests);
const threadId = ThreadId.make("thread");
const input = { threadId };
const task = { ...input, taskId: "task", revision: 2 };
const answer = { ...task, questionId: "question", optionId: "option" };
const snapshot = { threadId, task: null, activities: [] };
function sent(socket: MockWebSocket) {
  return socket.sent
    .map((frame) => JSON.parse(frame))
    .filter((message) => message._tag === "Request");
}
function reply(socket: MockWebSocket, requestId: string, value: unknown) {
  socket.serverMessage(
    JSON.stringify({ _tag: "Exit", requestId, exit: { _tag: "Success", value } }),
  );
}

it("sends only scoped selectors and listens for this thread until unsubscribe", async () => {
  const api = createWorkspaceAccessApi(createTransport(transports));
  const refresh = vi.fn();
  const stop = api.subscribe(input, refresh);
  const pending = api.get(input);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(2));
  const sub = sent(socket).find((row) => row.tag === methods.subscribe);
  const read = sent(socket).find((row) => row.tag === methods.get);
  expect(sub.payload).toEqual(input);
  expect(read.payload).toEqual(input);
  reply(socket, read.id, snapshot);
  await expect(pending).resolves.toEqual(snapshot);
  socket.serverMessage(
    JSON.stringify({ _tag: "Chunk", requestId: sub.id, values: [{ threadId: "other" }, input] }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  const forged = {
    ...answer,
    origin: { messageId: "forged" },
    backendId: "other",
    sessionEpoch: "invented",
  };
  const answered = api.answer(forged);
  await waitFor(() => expect(sent(socket)).toHaveLength(3));
  const selection = sent(socket).find((row) => row.tag === methods.answer);
  expect(selection.payload).toEqual(answer);
  reply(socket, selection.id, snapshot);
  await expect(answered).resolves.toEqual(snapshot);
  const revoked = api.revoke(forged);
  await waitFor(() => expect(sent(socket)).toHaveLength(4));
  const revoke = sent(socket).find((row) => row.tag === methods.revoke);
  expect(revoke.payload).toEqual(task);
  reply(socket, revoke.id, snapshot);
  await expect(revoked).resolves.toEqual(snapshot);
  stop();
  await waitFor(() =>
    expect(socket.sent.some((frame) => JSON.parse(frame)._tag === "Interrupt")).toBe(true),
  );
});

it("sends only draft identity, provider and explicit choice without client configuration", async () => {
  const api = createWorkspaceAccessApi(createTransport(transports));
  const forged = {
    threadId,
    selected: true,
    endpoint: "http://invented",
    backendId: "client",
    provider: "claudeAgent" as const,
  };
  const reading = api.isolation!(forged);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(1));
  const read = sent(socket)[0];
  expect(read).toMatchObject({ tag: methods.isolation });
  expect(read.payload).toEqual({ threadId, provider: "claudeAgent" });
  reply(socket, read.id, { available: true, provider: "claudeAgent", selected: false });
  await expect(reading).resolves.toEqual({
    available: true,
    provider: "claudeAgent",
    selected: false,
  });
  const updating = api.selectIsolation!(forged);
  await waitFor(() => expect(sent(socket)).toHaveLength(2));
  const update = sent(socket)[1];
  expect(update).toMatchObject({ tag: methods.selectIsolation });
  expect(update.payload).toEqual({ threadId, provider: "claudeAgent", selected: true });
  reply(socket, update.id, { available: true, provider: "claudeAgent", selected: true });
  await expect(updating).resolves.toEqual({
    available: true,
    provider: "claudeAgent",
    selected: true,
  });
});

it("selects a project only by opaque choice, not a client-supplied path or project", async () => {
  const api = createWorkspaceAccessApi(createTransport(transports));
  const forged = {
    threadId,
    query: "Twin",
    choiceId: "choice",
    projectId: "project",
    path: "/forged",
    hostId: "other",
  };
  const reading = api.catalog!(forged);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(1));
  const request = sent(socket)[0];
  expect(request.tag).toBe(methods.catalog);
  expect(request.payload).toEqual({ threadId, query: "Twin" });
  const choice = { choiceId: "choice", name: "Twin", hostLabel: "SSH · dev", path: "/work/twin" };
  const page = { threadId, choices: [choice], truncated: false };
  reply(socket, request.id, page);
  await expect(reading).resolves.toEqual(page);
  const picking = api.selectProject!(forged);
  await waitFor(() => expect(sent(socket)).toHaveLength(2));
  const select = sent(socket)[1];
  expect(select.tag).toBe(methods.selectProject);
  expect(select.payload).toEqual({ threadId, choiceId: "choice" });
  const entry = {
    name: choice.name,
    path: choice.path,
    entryKind: "directory",
    workspace: {
      hostId: "host",
      hostLabel: choice.hostLabel,
      kind: "project",
      destinationId: "catalog:opaque",
    },
  };
  reply(socket, select.id, { threadId, entry });
  await expect(picking).resolves.toEqual({ threadId, entry });
});

it("does not disconnect or retry discovery against an older backend", async () => {
  const api = createWorkspaceAccessApi(createTransport(transports));
  const request = { threadId, query: "" };
  const reading = api.catalog!(request);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(1));
  socket.serverMessage(
    JSON.stringify({ _tag: "Defect", defect: `Unknown request tag: ${methods.catalog}` }),
  );
  await expect(reading).resolves.toBeNull();
  await expect(api.catalog!(request)).resolves.toBeNull();
  expect(sent(socket)).toHaveLength(1);
});

it("hides draft isolation when the backend does not support the method", async () => {
  const api = createWorkspaceAccessApi(createTransport(transports));
  const pending = api.isolation!(input);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(1));
  socket.serverMessage(
    JSON.stringify({ _tag: "Defect", defect: `Unknown request tag: ${methods.isolation}` }),
  );
  const disabled = { available: false, selected: false };
  await expect(pending).resolves.toEqual(disabled);
  await expect(api.isolation!(input)).resolves.toEqual(disabled);
  expect(sent(socket)).toHaveLength(1);
});

it("keeps an older backend connected without advertising workspace data", async () => {
  const protocolFailure = vi.fn();
  const api = createWorkspaceAccessApi(
    createTransport(transports, "ws://localhost:3020", { onProtocolFailure: protocolFailure }),
  );
  const result = api.get(input);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  await waitFor(() => expect(sent(socket)).toHaveLength(1));
  socket.serverMessage(
    JSON.stringify({ _tag: "Defect", defect: `Unknown request tag: ${methods.get}` }),
  );
  await expect(result).resolves.toBeNull();
  await expect(api.get(input)).resolves.toBeNull();
  expect(sent(socket)).toHaveLength(1);
  expect(protocolFailure).not.toHaveBeenCalled();
});
