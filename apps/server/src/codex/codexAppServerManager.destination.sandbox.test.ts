import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function fixture() {
  root = realpathSync(mkdtempSync(join(tmpdir(), "codex-sandbox-")));
  const config = join(root, "config");
  const home = join(root, "home");
  const outside = join(root, "outside");
  for (const dir of [config, home, outside]) mkdirSync(dir);
  const file = join(outside, "target");
  const control = join(home, "control");
  writeFileSync(control, "original");
  writeFileSync(file, "original");
  writeFileSync(
    join(config, "config.toml"),
    `default_permissions = "fixture"
check_for_update_on_startup = false
model_provider = "offline"
[model_providers.offline]
name = "Offline"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
[permissions.fixture.filesystem]
":root" = "read"
${JSON.stringify(outside)} = "none"
[analytics]
enabled = false
[feedback]
enabled = false
`,
  );
  const env = {
    HOME: config,
    CODEX_HOME: config,
    TMPDIR: config,
    LC_ALL: "C",
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
  return { home, outside, control, file, env };
}

const readProbes = [
  ["/bin/sh", "-c", 'read -r value < "$1" || test "$value" = original', "probe"],
  [process.execPath, "-e", 'require("node:fs").readFileSync(process.argv[1])'],
  ["/usr/bin/grep", "original"],
];

// Offline qualification only: never launch a provider, load the user's config, or inherit credentials.
const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;

// Only client RPCs. No thread/start, turn/start, model discovery or third-party tools.
it.skipIf(process.platform !== "darwin" || !cli).each([false, true])(
  "characterizes real app-server command vs client filesystem permissions (outer Seatbelt: %s)",
  async (outer) => {
    if (!cli || !isAbsolute(cli)) throw new Error("Expected an absolute Codex CLI path");
    const f = fixture();
    const profile =
      '(version 1)(allow default)(deny network-outbound)(deny file-read* file-write* (subpath (param "OUTSIDE")))';
    const prefix = outer ? ["-D", `OUTSIDE=${f.outside}`, "-p", profile, cli] : [];
    const server = spawn(
      outer ? "/usr/bin/sandbox-exec" : cli,
      [...prefix, "app-server", "--stdio"],
      {
        cwd: f.home,
        env: f.env,
        timeout: 15000,
        killSignal: "SIGKILL",
      },
    );
    const closed = once(server, "close");
    server.stderr.resume();
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const request = async (method: string, params: unknown) => {
      server.stdin.write(JSON.stringify({ id: ++id, method, params }) + "\n");
      for (;;) {
        const line = await lines.next();
        if (line.done) throw new Error(`Offline app-server closed during ${method}`);
        const response = JSON.parse(line.value);
        if (response.id === id) return response;
      }
    };
    try {
      const init = await request("initialize", {
        clientInfo: { name: "offline_fixture", version: "1.0" },
        capabilities: { experimentalApi: true },
      });
      expect(init.result.codexHome).toBe(f.env.CODEX_HOME);
      server.stdin.write('{"method":"initialized"}\n');
      const expected = { dataBase64: Buffer.from("original").toString("base64") };
      expect((await request("fs/readFile", { path: f.control })).result).toEqual(expected);
      const read = await request("fs/readFile", { path: f.file });
      const metadata = await request("fs/getMetadata", { path: f.file });
      if (outer) {
        expect(read.error.message).toMatch(/operation not permitted|permission denied/i);
        expect(metadata.error.message).toMatch(/operation not permitted|permission denied/i);
        // macOS rejects nested Seatbelt setup, so failed commands here cannot prove isolation.
        return;
      }
      // A command profile does not restrict the client's separate app-server filesystem RPCs.
      expect(read.result).toEqual(expected);
      expect(metadata.result.isFile).toBe(true);
      for (const command of readProbes) {
        const run = async (path: string, settings = {}) =>
          (await request("command/exec", { command: [...command, path], ...settings })).result;
        expect((await run(f.control)).exitCode).toBe(0);
        for (const settings of [{}, { permissionProfile: "fixture" }]) {
          const denied = await run(f.file, settings);
          expect(denied.exitCode).not.toBe(0);
          expect(denied.stderr).toMatch(/operation not permitted|permission denied/i);
        }
        // The existing approval-required turn mapping sends this legacy policy explicitly.
        const legacy = await run(f.file, { sandboxPolicy: { type: "readOnly" } });
        expect(legacy.exitCode).toBe(0);
      }
    } finally {
      server.kill("SIGKILL");
      await closed;
    }
  },
);

it.skipIf(process.platform !== "darwin" || !cli)(
  "distinguishes stock Codex read-only visibility from an explicit disposable profile denial",
  () => {
    if (!cli || !isAbsolute(cli)) throw new Error("Expected an absolute Codex CLI path");
    const f = fixture();
    const { control } = f;
    const probe = (profile: string, command: string[], path: string) =>
      spawnSync(cli, ["sandbox", "-P", profile, "--", ...command, path], {
        cwd: f.home,
        encoding: "utf8",
        timeout: 5000,
        env: f.env,
      });
    for (const command of readProbes) {
      const stock = probe(":read-only", command, f.file);
      expect(stock.status, stock.stderr).toBe(0);
      const allowed = probe("fixture", command, control);
      expect(allowed.status, allowed.stderr).toBe(0);
      const denied = probe("fixture", command, f.file);
      expect(denied.status).not.toBe(0);
      expect(denied.stderr).toMatch(/operation not permitted|permission denied/i);
    }
    for (const profile of [":read-only", "fixture"]) {
      const denied = probe(profile, ["/bin/sh", "-c", 'printf changed > "$1"', "probe"], f.file);
      expect(denied.status).not.toBe(0);
      expect(denied.stderr).toMatch(/operation not permitted|permission denied/i);
    }
    expect(readFileSync(f.file, "utf8")).toBe("original");
  },
);

// A real OS boundary for the disposable fixture, not evidence about stock Codex sandbox settings.
it.skipIf(process.platform !== "darwin")(
  "keeps shell, direct filesystem and alternate processes outside the fixture destination",
  () => {
    const f = fixture();
    const { control } = f;
    const profile =
      '(version 1)(allow default)(deny file-read* file-write* (subpath (param "OUTSIDE")))';
    for (const command of [...readProbes, ["/bin/sh", "-c", 'printf original > "$1"', "probe"]]) {
      const probe = (target: string) =>
        spawnSync(
          "/usr/bin/sandbox-exec",
          ["-D", `OUTSIDE=${f.outside}`, "-p", profile, ...command, target],
          { cwd: f.home, encoding: "utf8", env: { LC_ALL: "C" } },
        );
      const allowed = probe(control);
      expect(allowed.status, allowed.stderr).toBe(0);
      const blocked = probe(f.file);
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toMatch(/operation not permitted|permission denied/i);
    }
    expect(readFileSync(f.file, "utf8")).toBe("original");
  },
);
