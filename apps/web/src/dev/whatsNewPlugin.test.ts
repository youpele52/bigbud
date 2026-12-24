import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build, createLogger, createServer, type InlineConfig, type ViteDevServer } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { whatsNewPlugin } from "./whatsNewPlugin";

const MODULE_ID = "virtual:bigbud-whats-new";
const changelog = (version: string) =>
  `## What's new?\n\n- **[A](#a):** Summary\n\n## v${version} (3 January, 2027)\n\n### A\n\nText\n`;

let directory: string;
let changelogPath: string;
let server: ViteDevServer | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bigbud-whats-new-"));
  changelogPath = join(directory, "CHANGELOG.md");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(directory, { recursive: true, force: true });
});

function config(): InlineConfig {
  return {
    configFile: false,
    root: join(import.meta.dirname, "../.."),
    logLevel: "silent",
    plugins: [whatsNewPlugin(changelogPath)],
  };
}

async function runBuild() {
  const entry = join(directory, "entry.js");
  await writeFile(entry, `export { default } from "${MODULE_ID}";`);
  return build({
    ...config(),
    build: { write: false, minify: false, lib: { entry, formats: ["es"] } },
  });
}

async function startServer(customLogger = createLogger("silent")): Promise<ViteDevServer> {
  server = await createServer({
    ...config(),
    customLogger,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false },
  });
  return server;
}

it("embeds the notes in a build", async () => {
  await writeFile(changelogPath, changelog("2.0.0"));
  expect(JSON.stringify(await runBuild())).toContain("2.0.0");
});

it("fails the build when the changelog is malformed", async () => {
  await writeFile(changelogPath, changelog("2.0.0").replace("(#a)", "(#b)"));
  await expect(runBuild()).rejects.toThrow("Changelog line 3: ");
});

it("warns and serves null on the dev server when the changelog is malformed", async () => {
  await writeFile(changelogPath, "Half edited");
  const logger = createLogger("silent");
  const warn = vi.spyOn(logger, "warn");
  const dev = await startServer(logger);
  await expect(dev.ssrLoadModule(MODULE_ID)).resolves.toMatchObject({ default: null });
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("Changelog line 1: "),
    expect.anything(),
  );
});

it("reloads the page with new notes when the changelog changes", async () => {
  await writeFile(changelogPath, changelog("2.0.0"));
  const { environments, watcher } = await startServer();
  const loadNotes = async () => (await environments.client.transformRequest(MODULE_ID))?.code;
  const send = vi.spyOn(environments.client.hot, "send");
  expect(await loadNotes()).toContain("2.0.0");
  await vi.waitFor(() => expect(watcher.getWatched()[directory]).toContain("CHANGELOG.md"), {
    timeout: 5_000,
  });

  await writeFile(changelogPath, changelog("2.1.0"));
  await vi.waitFor(
    () => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "full-reload" })),
    { timeout: 10_000 },
  );
  expect(await loadNotes()).toContain("2.1.0");
}, 20_000);
