import type { SessionInfo } from "@opencode/client";
import { describe, expect, it } from "vitest";
import { V2TextGenerationUncertain } from "./TextGeneration.errors.ts";
import {
  makeV2AuxiliaryTextGenerator,
  V2_TEXT_GENERATION_PERMISSIONS,
} from "./TextGeneration.native.ts";
import { V2_DISPOSABLE_STALE_MS } from "./TextGeneration.disposable.ts";
import {
  makeTextGenerationHttpFixture,
  textGenerationSelection,
} from "./TextGeneration.fixture.ts";

const request = (signal = new AbortController().signal, disposable = true) => ({
  directory: "/fixture",
  operation: "generateDictationCleanup",
  prompt: "Only the dictated text and instructions",
  selection: textGenerationSelection,
  signal,
  disposable,
});
const hang = () => new Promise<string>(() => undefined);
const deletes = (fixture: ReturnType<typeof makeTextGenerationHttpFixture>) =>
  fixture.requests.filter(({ method }) => method === "DELETE").length;

function leftover(id: string, overrides: Partial<SessionInfo> = {}, disposable = "true") {
  return {
    id,
    location: { directory: "/fixture" },
    permissions: V2_TEXT_GENERATION_PERMISSIONS,
    time: { created: Date.now() - V2_DISPOSABLE_STALE_MS - 1_000, updated: 0 },
    metadata: {
      bigbud_provider: "opencodeV2",
      bigbud_workload: "text-generation",
      bigbud_storage: "verified-storage",
      bigbud_disposable: disposable,
    },
    ...overrides,
  } as unknown as SessionInfo;
}

describe("disposable V2 auxiliary generation", () => {
  it("removes its own session after a timeout and frees the capacity", async () => {
    const fixture = makeTextGenerationHttpFixture();
    fixture.options.generate = hang;
    const run = makeV2AuxiliaryTextGenerator({ ...fixture, maxConcurrent: 1, timeoutMs: 20 });
    const failure = await run(request()).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(V2TextGenerationUncertain);
    expect(fixture.sessions.size).toBe(0);
    expect(deletes(fixture)).toBe(1);
    // The private text is gone and the next request is admitted.
    fixture.options.generate = undefined;
    await expect(run(request())).resolves.toBe(fixture.options.text);
  });

  it("removes its own session when the caller cancels mid-generation", async () => {
    const fixture = makeTextGenerationHttpFixture();
    const controller = new AbortController();
    fixture.options.generate = () => {
      setTimeout(() => controller.abort(), 0);
      return hang();
    };
    await expect(
      makeV2AuxiliaryTextGenerator(fixture)(request(controller.signal)),
    ).rejects.toThrow();
    expect(fixture.sessions.size).toBe(0);
  });

  it("still retains the session, as uncertain, when removal fails", async () => {
    const fixture = makeTextGenerationHttpFixture();
    fixture.options.generate = hang;
    fixture.options.failDelete = true;
    const run = makeV2AuxiliaryTextGenerator({ ...fixture, maxConcurrent: 1, timeoutMs: 20 });
    await expect(run(request())).rejects.toBeInstanceOf(V2TextGenerationUncertain);
    expect(fixture.sessions.size).toBe(1);
    await expect(run(request())).rejects.toThrow("capacity");
  });

  it("keeps the old retain-on-timeout behaviour for other operations", async () => {
    const fixture = makeTextGenerationHttpFixture();
    fixture.options.generate = hang;
    const run = makeV2AuxiliaryTextGenerator({ ...fixture, timeoutMs: 20 });
    await expect(run(request(undefined, false))).rejects.toBeInstanceOf(V2TextGenerationUncertain);
    expect(fixture.sessions.size).toBe(1);
    expect(deletes(fixture)).toBe(0);
  });

  it("sweeps stale disposable leftovers without touching anything else", async () => {
    const fixture = makeTextGenerationHttpFixture();
    const sessions: Array<[string, SessionInfo]> = [
      ["ses_stale", leftover("ses_stale")],
      ["ses_recent", leftover("ses_recent", { time: { created: Date.now(), updated: 0 } })],
      ["ses_durable", leftover("ses_durable", {}, "false")],
      ["ses_foreign", leftover("ses_foreign", { permissions: [] } as Partial<SessionInfo>)],
    ];
    for (const [id, session] of sessions) fixture.sessions.set(id, session);
    await expect(
      makeV2AuxiliaryTextGenerator({ ...fixture, maxConcurrent: 8 })(request()),
    ).resolves.toBe(fixture.options.text);
    expect([...fixture.sessions.keys()].toSorted()).toEqual([
      "ses_durable",
      "ses_foreign",
      "ses_recent",
    ]);
  });
});
