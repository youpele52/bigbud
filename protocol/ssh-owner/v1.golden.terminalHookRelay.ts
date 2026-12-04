import type { Message } from "./v1.golden.codec.ts";

type Frame = (tag: number, body: Message) => Message;

/**
 * Direct SSH terminal hook relay lease: Request 230–232 and Reply 121, plus a
 * terminal prepare that carries the relay's env file path (field 7). The socket
 * and env file paths are agent-made; neither carries a credential.
 */
export function terminalHookRelayWireCases(request: Frame, reply: Frame): Record<string, Message> {
  const lease = new Uint8Array(32).fill(94);
  return {
    terminal_hook_relay_open: request(230, [[1, lease]]),
    terminal_hook_relay_status: request(231, [[1, lease]]),
    terminal_hook_relay_close: request(232, [[1, lease]]),
    terminal_hook_relay_listening: reply(121, [
      [1, lease],
      [2, 1],
      [3, "/tmp/bigbud-oc1-0123456789abcdef/s"],
    ]),
    terminal_hook_relay_exited: reply(121, [
      [1, lease],
      [2, 3],
      [4, 0],
    ]),
    terminal_prepare_hook_env_file: request(28, [
      [1, "/home/tester/work"],
      [2, "thread"],
      [3, "terminal"],
      [4, 80],
      [5, 24],
      [7, "/home/tester/.bigbud/agent/run/hooks/p-1.env"],
    ]),
  };
}
