import { link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { download, trustedUrl, type Artifact } from "./download";

const artifact: Artifact = {
  id: "voice-test",
  name: "test",
  repository: "example/model",
  revision: "a".repeat(40),
  sha256: "b".repeat(64),
  bytes: 5,
  filename: "test.gguf",
  languages: ["en"],
  live: true,
  installed: false,
  external: false,
  license: "MIT",
};
let root: string;
let file: string;
const fetchMock = vi.fn<typeof fetch>();
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "voice-test-"));
  file = join(root, `voice-test.${artifact.sha256}.partial`);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  await rm(root, { recursive: true, force: true });
});
const run = () => download(root, artifact, new AbortController().signal, () => {});
describe("speech artifact downloads", () => {
  it("does not truncate a hard-linked external file", async () => {
    const external = join(root, "existing.gguf");
    await writeFile(external, "original bytes");
    await link(external, file);
    await expect(run()).rejects.toThrow("Invalid download file");
    expect(await readFile(external, "utf8")).toBe("original bytes");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform === "win32")(
    "does not create the target of a dangling link",
    async () => {
      const external = join(root, "missing.gguf");
      await symlink(external, file);
      await expect(run()).rejects.toThrow("Invalid download file");
      await expect(readFile(external)).rejects.toMatchObject({ code: "ENOENT" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it("does not resume a different pinned digest", async () => {
    const old = join(root, `voice-test.${"c".repeat(64)}.partial`);
    await writeFile(old, "old");
    fetchMock.mockResolvedValue(new Response("hello"));
    await run();
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty("range");
    expect(await readFile(old, "utf8")).toBe("old");
    expect(await readFile(file, "utf8")).toBe("hello");
  });
  it("resumes only a matching range", async () => {
    await writeFile(file, "he");
    fetchMock.mockResolvedValue(
      new Response("llo", { status: 206, headers: { "content-range": "bytes 2-4/5" } }),
    );
    await run();
    expect(await readFile(file, "utf8")).toBe("hello");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ headers: expect.objectContaining({ range: "bytes=2-" }) }),
    );
  });
  it("restarts rather than appending when Range is ignored", async () => {
    await writeFile(file, "he");
    fetchMock.mockResolvedValue(new Response("hello"));
    await run();
    expect(await readFile(file, "utf8")).toBe("hello");
  });
  it("rejects wrong offsets and oversized responses", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response("abc", { status: 206, headers: { "content-range": "bytes 2-4/5" } }),
      )
      .mockResolvedValueOnce(new Response("excess"));
    await expect(run()).rejects.toThrow();
    await expect(run()).rejects.toThrow();
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not follow redirects to unrelated hosts", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://huggingface.co.invalid/model" },
      }),
    );
    await expect(run()).rejects.toThrow("Untrusted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(trustedUrl(new URL("http://huggingface.co"))).toBe(false);
  });
});
