import { execFile, execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

const run = promisify(execFile);
const source = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

it.runIf(process.platform === "darwin" && process.env.BIGBUD_TEST_DESKTOP_RESTART === "1")(
  "keeps an edited draft and resubscribes through real preload IPC and a replacement child",
  async () => {
    const dir = await mkdtemp("/private/tmp/bb-restart-");
    try {
      const bun = execFileSync("bun", ["-e", "console.log(process.execPath)"], {
        encoding: "utf8",
      }).trim();
      const electron = createRequire(import.meta.url)("electron") as string;
      const server = process.env.BIGBUD_TEST_DESKTOP_SERVER_BUNDLE;
      if (server) {
        if (!server.startsWith("/private/tmp/") || !server.endsWith("/dist/bin.mjs"))
          throw new Error("Use only the disposable local server build");
        await mkdir(join(dir, "userdata"));
        await writeFile(
          join(dir, "userdata", "settings.json"),
          JSON.stringify({
            providers: Object.fromEntries(
              [
                "codex",
                "claudeAgent",
                "copilot",
                "opencodeV2",
                "pi",
                "cliProxy",
                "cursor",
                "devin",
                "muse",
              ].map((name) => [name, { enabled: false }]),
            ),
          }),
        );
        await writeFile(join(dir, "note.txt"), "fixture-only");
      }
      const env = {
        HOME: dir,
        CFFIXED_USER_HOME: dir,
        TMPDIR: dir,
        PATH: "/usr/bin:/bin",
        BIGBUD_TEST_BUN: bun,
        ...(server ? { BIGBUD_TEST_DESKTOP_SERVER_BUNDLE: server } : {}),
      };
      for (const [entry, output] of [
        ["./backendRestart.live.main.ts", "main.cjs"],
        ["../preload.ts", "preload.cjs"],
        ["../../../web/src/rpc/wsTransport.desktopRestart.live.fixture.ts", "renderer.js"],
      ] as const) {
        const flags =
          output === "renderer.js"
            ? ["--target=browser", "--format=iife", "--define", "import.meta.env={}"]
            : ["--target=node", "--format=cjs", "--external", "electron"];
        await run(bun, ["build", source(entry), ...flags, "--outfile", join(dir, output)], {
          cwd: dir,
          env,
          timeout: 10000,
        });
      }
      await copyFile(source("./backendRestart.live.child.mjs"), join(dir, "child.mjs"));
      await writeFile(
        join(dir, "index.html"),
        `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src ws://127.0.0.1:*"><textarea></textarea><script src="renderer.js"></script>`,
      );
      await run(
        electron,
        [
          `--user-data-dir=${dir}/data`,
          "--disable-background-networking",
          "--use-mock-keychain",
          join(dir, "main.cjs"),
        ],
        { cwd: dir, env, timeout: server ? 52000 : 25000 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60000,
);
