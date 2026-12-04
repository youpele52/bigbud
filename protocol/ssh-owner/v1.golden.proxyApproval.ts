import type { Message } from "./v1.golden.codec.ts";

/**
 * U27 step 4 / U32 approved proxy commands (Request 200–203, Reply 111–112,
 * ErrorCode 83–85; v1.proxy_approval.proto). The refused directive's name
 * travels in the inspection (Reply 111), never on `Error`.
 */
export function proxyApprovalWireCases(
  request: (tag: number, body: Message) => Message,
  reply: (tag: number, body: Message) => Message,
) {
  const challenge = new Uint8Array(32).fill(0xa7);
  const digest = new Uint8Array(32).fill(0x5c);
  const error = (code: number) => reply(10, [[1, code]]);
  return {
    inspect_proxy_command: request(200, [[1, "devbox"]]),
    approve_proxy_command: request(201, [[1, challenge]]),
    revoke_proxy_command: request(202, [[1, "devbox"]]),
    list_proxy_approvals: request(203, []),
    proxy_command_approval_required: reply(111, [
      [1, "devbox"],
      [2, 2],
      [3, 1],
      [4, "/opt/tools/connect devbox.example.test 22"],
      [5, "/opt/tools/connect"],
      [6, digest],
      [7, challenge],
      [8, 300_000],
    ]),
    proxy_command_approval_match_exec_changed: reply(111, [
      [1, "devbox"],
      [2, 3],
      [3, 2],
      [4, "/usr/bin/test -e /tmp/on-vpn"],
      [5, "/usr/bin/test"],
      [6, digest],
      [7, challenge],
      [8, 300_000],
    ]),
    proxy_command_approval_clear: reply(111, [
      [1, "devbox"],
      [2, 1],
    ]),
    proxy_command_directive_refused: reply(111, [
      [1, "devbox"],
      [2, 4],
      [9, "KnownHostsCommand"],
    ]),
    proxy_approvals: reply(112, [
      [
        1,
        [
          [1, "devbox"],
          [2, 1],
          [3, "/opt/tools/connect devbox.example.test 22"],
          [4, "/opt/tools/connect"],
          [5, digest],
        ],
      ],
    ]),
    proxy_approvals_empty: reply(112, []),
    error_proxy_command_approval_required: error(83),
    error_proxy_command_changed: error(84),
    error_directive_refused: error(85),
  };
}
