import { expect, it } from "vitest";
import { rpcClientMock } from "./wsNativeApi.test.helpers";

it("passes command history calls and the AI abort signal through unchanged", async () => {
  const { createWsNativeApi } = await import("./wsNativeApi");
  const api = createWsNativeApi();
  const pane = { threadId: "t", terminalId: "a" };

  rpcClientMock.terminal.commandHistoryList.mockResolvedValue({ scopeKey: "s", revision: "1" });
  await expect(api.terminal.commandHistoryList!(pane)).resolves.toEqual({
    scopeKey: "s",
    revision: "1",
  });
  expect(rpcClientMock.terminal.commandHistoryList).toHaveBeenCalledWith(pane);

  rpcClientMock.terminal.commandHistoryRecord.mockResolvedValue({ accepted: false });
  await api.terminal.commandHistoryRecord!({ ...pane, command: "ls" });
  expect(rpcClientMock.terminal.commandHistoryRecord).toHaveBeenCalledWith({
    ...pane,
    command: "ls",
  });

  rpcClientMock.terminal.commandHistoryClear.mockResolvedValue({ deleted: 0 });
  await expect(api.terminal.commandHistoryClear!()).resolves.toEqual({ deleted: 0 });
  expect(rpcClientMock.terminal.commandHistoryClear).toHaveBeenCalledWith();

  const signal = new AbortController().signal;
  const input = { ...pane, line: "git sta", requestId: "r-1" };
  rpcClientMock.terminal.commandSuggestionAi.mockResolvedValue({ suffix: null });
  await expect(api.terminal.commandSuggestionAi!(input, { signal })).resolves.toEqual({
    suffix: null,
  });
  expect(rpcClientMock.terminal.commandSuggestionAi).toHaveBeenCalledWith(input, { signal });
});
