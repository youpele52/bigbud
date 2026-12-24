import * as Rpc from "effect/rpc/Rpc";
import { WS_METHODS } from "../constants/websocket.constant";
import { TerminalError } from "../workspace/terminal";
import {
  TerminalCommandHistoryClearInput,
  TerminalCommandHistoryClearResult,
  TerminalCommandHistoryListInput,
  TerminalCommandHistoryListResult,
  TerminalCommandHistoryRecordInput,
  TerminalCommandHistoryRecordResult,
  TerminalCommandSuggestionAiInput,
  TerminalCommandSuggestionAiResult,
} from "../workspace/terminal.commandSuggestions";

export const WsTerminalCommandHistoryListRpc = Rpc.make(WS_METHODS.terminalCommandHistoryList, {
  payload: TerminalCommandHistoryListInput,
  success: TerminalCommandHistoryListResult,
  error: TerminalError,
});

export const WsTerminalCommandHistoryRecordRpc = Rpc.make(WS_METHODS.terminalCommandHistoryRecord, {
  payload: TerminalCommandHistoryRecordInput,
  success: TerminalCommandHistoryRecordResult,
  error: TerminalError,
});

export const WsTerminalCommandHistoryClearRpc = Rpc.make(WS_METHODS.terminalCommandHistoryClear, {
  payload: TerminalCommandHistoryClearInput,
  success: TerminalCommandHistoryClearResult,
  error: TerminalError,
});

export const WsTerminalCommandSuggestionAiRpc = Rpc.make(WS_METHODS.terminalCommandSuggestionAi, {
  payload: TerminalCommandSuggestionAiInput,
  success: TerminalCommandSuggestionAiResult,
  error: TerminalError,
});

export const TerminalCommandSuggestionRpcs = [
  WsTerminalCommandHistoryListRpc,
  WsTerminalCommandHistoryRecordRpc,
  WsTerminalCommandHistoryClearRpc,
  WsTerminalCommandSuggestionAiRpc,
] as const;
