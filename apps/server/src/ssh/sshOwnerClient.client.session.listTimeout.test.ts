import { expect, it, vi } from "vitest";

import { classifyListTimeout } from "./sshOwnerClient.client.session.listTimeout.ts";
import { markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/** A folder list's timeout is a loss only when the target also fails to answer. */
const timedOut = () => new SshOwnerClientOwnerError("listTimedOut");
const codeOf = (value: unknown) => (value as { code?: string }).code;
const answered = async ({ onDispatch }: { onDispatch: () => void }) => {
  onDispatch();
  return "shells";
};

it("keeps a slow list's own timeout when the host answers a ping", async () => {
  const ping = vi.fn(answered);
  expect(codeOf(await classifyListTimeout("listFolders", timedOut(), ping, () => true))).toBe(
    "listTimedOut",
  );
  expect(ping).toHaveBeenCalledOnce();
});

it("makes it a transport failure when the ping misses or the target already reconnects", async () => {
  const missed = vi.fn(async ({ onDispatch }: { onDispatch: () => void }) => {
    onDispatch();
    throw new SshOwnerClientOwnerError("transportLost");
  });
  expect(codeOf(await classifyListTimeout("listFolders", timedOut(), missed, () => true))).toBe(
    "connectionTimedOut",
  );
  const unused = vi.fn(answered);
  expect(codeOf(await classifyListTimeout("listFolders", timedOut(), unused, () => false))).toBe(
    "connectionTimedOut",
  );
  expect(unused).not.toHaveBeenCalled();
});

it("a ping never sent says nothing about the host; other errors and verbs are untouched", async () => {
  const unsent = async () => {
    throw markUnsent(new SshOwnerClientOwnerError("connectionTimedOut"));
  };
  expect(codeOf(await classifyListTimeout("listFolders", timedOut(), unsent, () => true))).toBe(
    "listTimedOut",
  );
  const other = new SshOwnerClientOwnerError("listFailed");
  expect(await classifyListTimeout("listFolders", other, unsent, () => false)).toBe(other);
  const read = timedOut();
  expect(await classifyListTimeout("proofWorkspaceRead", read, unsent, () => false)).toBe(read);
});

it("a caller that gave up gets its own timeout, with no ping, and a pending ping is withdrawn (round 3)", async () => {
  const ping = vi.fn(answered);
  const gone = AbortSignal.abort(new Error("caller gave up"));
  expect(codeOf(await classifyListTimeout("listFolders", timedOut(), ping, () => true, gone))).toBe(
    "listTimedOut",
  );
  expect(ping).not.toHaveBeenCalled();
  const controller = new AbortController();
  let withdrawn = false;
  const queued = vi.fn(
    ({ signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => {
          withdrawn = true;
          reject(markUnsent(new SshOwnerClientOwnerError("ownerBusy")));
        }),
      ),
  );
  const pending = classifyListTimeout(
    "listFolders",
    timedOut(),
    queued,
    () => true,
    controller.signal,
  );
  controller.abort(new Error("caller gave up"));
  expect(codeOf(await pending)).toBe("listTimedOut");
  expect(withdrawn).toBe(true);
});
