import { once } from "node:events";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MessageChannel } from "node:worker_threads";
import { expect, it } from "vitest";
import {
  serveOpenCodeBatches,
  type OpenCodeBatchInput,
  type OpenCodeBatchOutput,
} from "./externalUsage.opencode.worker.batch";

function seed(file: string, id: string) {
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE message(id TEXT, data TEXT, time_created INTEGER)");
    db.prepare("INSERT INTO message VALUES(?,?,?)").run(
      id,
      JSON.stringify({ role: "assistant", tokens: { input: 7, output: 2 } }),
      10,
    );
  } finally {
    db.close();
  }
}

it("releases the read transaction between pages and reopens a replaced database", async () => {
  const root = await mkdtemp(join(tmpdir(), "bigbud-worker-connection-"));
  const file = join(root, "fixture.db");
  const { port1, port2 } = new MessageChannel();
  serveOpenCodeBatches(port1);
  async function read(signature: string) {
    const wait = once(port2, "message");
    const input: OpenCodeBatchInput = {
      file,
      range: "all",
      generatedAtMs: 100,
      tableIndex: 0,
      cursorCreated: null,
      cursorRowid: null,
    };
    // oxlint-disable-next-line require-post-message-target-origin -- Local Node port.
    port2.postMessage({ input, signature });
    return (await wait)[0] as OpenCodeBatchOutput;
  }
  try {
    seed(file, "first");
    expect((await read("original")).records[0]?.id).toBe("first");
    const writer = new DatabaseSync(file);
    try {
      writer.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; ROLLBACK");
    } finally {
      writer.close();
    }
    seed(join(root, "replacement.db"), "replacement");
    await rename(join(root, "replacement.db"), file);
    expect((await read("replacement")).records.map((r) => r.id)).toEqual(["replacement"]);
  } finally {
    const closed = once(port1, "close");
    port2.close();
    await closed;
    await rm(root, { force: true, recursive: true });
  }
});
