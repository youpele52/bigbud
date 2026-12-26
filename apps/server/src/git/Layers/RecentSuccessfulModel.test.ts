import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ModelSelection } from "@bigbud/contracts";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import {
  makeRecentSuccessfulModel,
  readRecentModel,
  recentSuccessfulModelPath,
} from "./RecentSuccessfulModel.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function stateFile() {
  const dir = await mkdtemp(join(tmpdir(), "bigbud-recent-model-"));
  dirs.push(dir);
  return recentSuccessfulModelPath(dir);
}
const first: ModelSelection = { provider: "claudeAgent", model: "default" };
const second: ModelSelection = { provider: "codex", model: "gpt-fixture" };

it("remembers the latest success in memory and persists only the newest", async () => {
  const file = await stateFile();
  const store = makeRecentSuccessfulModel({ file, initial: null });
  expect(await Effect.runPromise(store.get)).toBeNull();
  await Effect.runPromise(Effect.all([store.record(first), store.record(second)]));
  expect(await Effect.runPromise(store.get)).toEqual(second);
  await vi.waitFor(async () => expect(await readRecentModel(file)).toEqual(second));
});

it("survives a restart and ignores missing, corrupt or oversized files", async () => {
  const file = await stateFile();
  expect(await readRecentModel(file)).toBeNull();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "{not json");
  expect(await readRecentModel(file)).toBeNull();
  await writeFile(file, JSON.stringify({ version: 1, selection: { provider: "nope" } }));
  expect(await readRecentModel(file)).toBeNull();
  await writeFile(file, " ".repeat(17 * 1024));
  expect(await readRecentModel(file)).toBeNull();
  const store = makeRecentSuccessfulModel({ file, initial: null });
  await Effect.runPromise(store.record(first));
  await vi.waitFor(async () => expect(await readRecentModel(file)).toEqual(first));
  const restarted = makeRecentSuccessfulModel({ file, initial: await readRecentModel(file) });
  expect(await Effect.runPromise(restarted.get)).toEqual(first);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1, selection: first });
});

it("ignores invalid selections", async () => {
  const store = makeRecentSuccessfulModel({ file: await stateFile(), initial: first });
  await Effect.runPromise(store.record({ provider: "unknown" } as unknown as ModelSelection));
  expect(await Effect.runPromise(store.get)).toEqual(first);
});

it("remembers only providers that can run every internal operation", async () => {
  const file = await stateFile();
  const store = makeRecentSuccessfulModel({ file, initial: first });
  await Effect.runPromise(store.record({ provider: "cursor", model: "composer" }));
  expect(await Effect.runPromise(store.get)).toEqual(first);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ version: 1, selection: { provider: "cursor", model: "composer" } }),
  );
  expect(await readRecentModel(file)).toBeNull();
});
