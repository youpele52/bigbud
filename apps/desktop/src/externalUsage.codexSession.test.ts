import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readExternalUsageSources } from "./externalUsage.sources";
import { buildExternalUsageSummary } from "./externalUsage.summary";

it("uses a cumulative Codex total only once in All, without replacing dated response usage", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "bigbud-codex-totals-")));
  vi.stubEnv("COPILOT_HOME", join(home, ".copilot"));
  vi.stubEnv("XDG_DATA_HOME", join(home, "xdg"));
  try {
    const root = join(home, ".codex", "sessions");
    await mkdir(root, { recursive: true });
    const time = "2026-12-01T10:00:00Z";
    const checkpoint = (total: number) => ({
      type: "event_msg",
      timestamp: time,
      payload: { type: "token_count", info: { total_token_usage: { total_tokens: total } } },
    });
    async function file(suffix: string, rows: unknown[]) {
      const header = {
        type: "session_meta",
        payload: { id: `00000000-0000-4000-8000-00000000000${suffix}` },
      };
      await writeFile(
        join(root, `${suffix}.jsonl`),
        [header, ...rows].map((v) => JSON.stringify(v)).join("\n"),
      );
    }
    await file("1", [checkpoint(10000), checkpoint(12000), checkpoint(12000)]);
    await file("2", [
      checkpoint(500),
      {
        type: "token_usage_record",
        timestamp: time,
        payload: { response_id: "reply", usage: { total_tokens: 500 } },
      },
    ]);
    const data = await readExternalUsageSources(home, () => true);
    const build = (range: "all" | "7d") =>
      buildExternalUsageSummary({ ...data, generatedAt: new Date(time), range }).summary;
    const all = build("all");
    expect(all.totals.usedTokens).toBe(12500);
    expect(all.totals.tokenMix?.unclassifiedTokens).toBe(12500);
    expect(all.buckets.map((b) => b.usedTokens)).toEqual([500]);
    expect(build("7d").totals.usedTokens).toBe(500);
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
