/**
 * Stop for OpenCode V2 native subagents observed under local Full access.
 *
 * Runs after the parent's own interrupt (thread Stop) and in session cleanup (archive, restart,
 * shutdown). Lists the parent's descendants (nested children too, bounded by the observer's
 * 32-child limit, each checked for parent, project and directory), interrupts every running one,
 * cancels its queued input and open questions, waits until it is observed idle, then lists again
 * to catch late starts. Queued subagent reports to the parent are cancelled so a stopped child
 * cannot wake it. Anything unconfirmed keeps the thread blocked with a plain message.
 *
 * Children enrolled through the qualified family guard are stopped by `Runtime.family.stop.ts`.
 *
 * @module OpencodeV2Runtime.subagents.stop
 */
import { setTimeout as delay } from "node:timers/promises";
import type { SessionActive, SessionInfo } from "@opencode/client";
import { v2Request } from "./Client.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { readV2ObservedChildren } from "./Runtime.subagents.read.ts";
import { V2_SUBAGENT_MAX_CHILDREN } from "./Runtime.subagents.map.ts";
import { v2MayHaveNativeSubagents } from "./Runtime.subagents.policy.ts";

export const V2_SUBAGENT_STOP_UNCONFIRMED =
  "V2 subagent Stop remains unconfirmed; a native subagent may still be running. New messages stay blocked; press Stop again to retry.";

const LIST_ROUNDS = 3;

/** Every descendant of the parent, breadth first, verified and bounded. */
async function listV2Descendants(owner: V2RuntimeSession, deadline: AbortSignal) {
  const validate = () => deadline.throwIfAborted();
  const found: SessionInfo[] = [];
  const active: Record<string, SessionActive> = {};
  const queue = [owner.native.id];
  while (queue.length) {
    const parentId = queue.shift()!;
    // Same parent-scoped, project- and directory-checked read the observer uses.
    const read = await readV2ObservedChildren(
      { ...owner, native: { ...owner.native, id: parentId } },
      validate,
    );
    for (const child of read.children) {
      if (child.id === owner.native.id || found.some((known) => known.id === child.id)) continue;
      if (found.length >= V2_SUBAGENT_MAX_CHILDREN)
        throw new Error("V2 native subagent inventory exceeds its bound.");
      found.push(child);
      queue.push(child.id);
    }
    Object.assign(active, read.active);
  }
  return { children: found, active };
}

async function stopV2Child(
  owner: V2RuntimeSession,
  id: string,
  running: boolean,
  deadline: AbortSignal,
) {
  const client = owner.lease.process.client;
  const request = <T>(name: string, run: (signal: AbortSignal) => Promise<T>) =>
    v2Request(name, run, { signal: deadline });
  const owned = <T extends { readonly sessionID: string }>(items: readonly T[], bound: number) => {
    if (items.length > bound || items.some((item) => item.sessionID !== id))
      throw new Error("V2 native subagent queue ownership/bound rejected.");
    return items;
  };
  const inbox = owned(
    await request("subagent inbox", (signal) =>
      client.session.inbox.list({ sessionID: id }, { signal }),
    ),
    1000,
  );
  if (running || inbox.length)
    await request("subagent interrupt", (signal) =>
      client.session.interrupt({ sessionID: id, resume: false }, { signal }),
    );
  for (const item of inbox)
    await request("subagent inbox.cancel", (signal) =>
      client.session.inbox.cancel({ sessionID: id, inboxID: item.id }, { signal }),
    );
  const forms = owned(
    await request("subagent forms", (signal) =>
      client.session.form.list({ sessionID: id }, { signal }),
    ),
    128,
  );
  for (const form of forms)
    await request("subagent form.cancel", (signal) =>
      client.session.form.cancel({ sessionID: id, formID: form.id }, { signal }),
    );
  for (;;) {
    const [active, queued, open] = await Promise.all([
      request("subagent active", (signal) => client.session.active({ signal })),
      request("subagent inbox", (signal) =>
        client.session.inbox.list({ sessionID: id }, { signal }),
      ),
      request("subagent forms", (signal) =>
        client.session.form.list({ sessionID: id }, { signal }),
      ),
    ]);
    if (!active[id] && !owned(queued, 1000).length && !owned(open, 128).length) return;
    await delay(50, undefined, { signal: deadline });
  }
}

/** Queued reports would wake the stopped parent again; cancel only those, never user input. */
async function cancelV2QueuedReports(owner: V2RuntimeSession, deadline: AbortSignal) {
  const client = owner.lease.process.client;
  const inbox = await v2Request(
    "parent report inbox",
    (signal) => client.session.inbox.list({ sessionID: owner.native.id }, { signal }),
    { signal: deadline },
  );
  if (inbox.length > 1000 || inbox.some((item) => item.sessionID !== owner.native.id))
    throw new Error("V2 parent inbox ownership/bound rejected.");
  for (const item of inbox) {
    if (item.type !== "synthetic" || item.payload.metadata?.source !== "subagent") continue;
    await v2Request(
      "parent report inbox.cancel",
      (signal) =>
        client.session.inbox.cancel({ sessionID: owner.native.id, inboxID: item.id }, { signal }),
      { signal: deadline },
    );
  }
}

/** Stop every observed native descendant, or block the thread and say Stop is unconfirmed. */
export async function stopV2NativeSubagents(owner: V2RuntimeSession, timeoutMs = 5000) {
  if (!v2MayHaveNativeSubagents(owner)) return;
  // New messages stay blocked until every child is confirmed stopped.
  owner.executionBlocked ??= V2_SUBAGENT_STOP_UNCONFIRMED;
  const deadline = AbortSignal.timeout(timeoutMs);
  const handled = new Set<string>();
  let unconfirmed = false;
  let settled = false;
  try {
    for (let round = 0; round < LIST_ROUNDS && !settled; round++) {
      const { children, active } = await listV2Descendants(owner, deadline);
      const fresh = children.filter(
        (child) =>
          !owner.family?.child(child.id) &&
          (!handled.has(child.id) || active[child.id]?.type === "running"),
      );
      settled = fresh.length === 0;
      await Promise.all(
        fresh.map(async (child) => {
          handled.add(child.id);
          await stopV2Child(owner, child.id, active[child.id]?.type === "running", deadline).catch(
            () => {
              unconfirmed = true;
            },
          );
        }),
      );
    }
    await cancelV2QueuedReports(owner, deadline);
  } catch {
    unconfirmed = true;
  }
  if (unconfirmed || !settled) {
    owner.executionBlocked = V2_SUBAGENT_STOP_UNCONFIRMED;
    throw new Error(V2_SUBAGENT_STOP_UNCONFIRMED);
  }
  if (owner.executionBlocked === V2_SUBAGENT_STOP_UNCONFIRMED) owner.executionBlocked = undefined;
}
