import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  cursorCredentialDatabasePath,
  cursorUsageCredentialFromToken,
  readCursorUsageCredential,
} from "./Layers/Cursor/Provider.usageLimits.credentials.ts";

const directories: string[] = [];
const execute = promisify(execFile);
const cursorCredentialModule = new URL(
  "./Layers/Cursor/Provider.usageLimits.credentials.ts",
  import.meta.url,
);

async function assertBunCursorCredential(home: string, path: string, expected: string) {
  // Bun can write a transpilation cache below HOME independently of database access.
  const runtimeHome = await directory();
  await execute(
    "bun",
    [
      "--no-env-file",
      "-e",
      `const {readCursorUsageCredential} = await import(${JSON.stringify(cursorCredentialModule.href)});
       const value = await readCursorUsageCredential(process.env.FIXTURE_DB);
       if (!process.versions.bun || value?.secret !== process.env.FIXTURE_EXPECTED) {
         throw new Error("Unexpected Bun Cursor credential fixture result");
       }`,
    ],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: runtimeHome,
        USERPROFILE: runtimeHome,
        TMPDIR: runtimeHome,
        FIXTURE_DB: path,
        FIXTURE_EXPECTED: expected,
      },
      timeout: 5_000,
    },
  );
}

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "bigbud-quota-credentials-"));
  directories.push(path);
  return path;
}

function token(payload = { sub: "auth0|user_fixture", exp: Date.now() / 1000 + 3600 }) {
  return `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.fixture`;
}

async function cursorDatabase(value: string | Buffer, wal = false) {
  const home = await directory();
  const path = join(home, "state.vscdb");
  const db = new DatabaseSync(path);
  if (wal) db.exec("PRAGMA journal_mode=WAL");
  db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
  db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/accessToken", value);
  return { home, path, db };
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("read-only Cursor desktop credentials", () => {
  it("resolves known platform paths without relative environment overrides", () => {
    expect(cursorCredentialDatabasePath("darwin", "/fixture", {})).toBe(
      "/fixture/Library/Application Support/Cursor/User/globalStorage/state.vscdb",
    );
    expect(cursorCredentialDatabasePath("linux", "/fixture", { XDG_CONFIG_HOME: "/config" })).toBe(
      "/config/Cursor/User/globalStorage/state.vscdb",
    );
    expect(cursorCredentialDatabasePath("linux", "/fixture", { XDG_CONFIG_HOME: "relative" })).toBe(
      "/fixture/.config/Cursor/User/globalStorage/state.vscdb",
    );
    expect(cursorCredentialDatabasePath("win32", "/fixture", {})).toBeUndefined();
    expect(cursorCredentialDatabasePath("aix", "/fixture", {})).toBeUndefined();
  });

  it("constructs a dashboard session from an existing JWT without renewing it", () => {
    const jwt = token();
    expect(cursorUsageCredentialFromToken(jwt)).toEqual({
      secret: jwt,
      headers: { Cookie: `WorkosCursorSessionToken=user_fixture%3A%3A${jwt}` },
    });
    expect(
      cursorUsageCredentialFromToken(token({ sub: "fixture", exp: Date.now() / 1000 + 30 })),
    ).toBeUndefined();
    expect(cursorUsageCredentialFromToken(undefined)).toBeUndefined();
  });

  it.each(["invalid", token({ sub: "user;injected", exp: Date.now() / 1000 + 3600 })])(
    "rejects invalid sessions without exposing their contents",
    (jwt) => {
      expect(() => cursorUsageCredentialFromToken(jwt)).toThrow(/Invalid Cursor session/);
    },
  );

  it.each(["text", "utf8", "utf16le"] as const)(
    "reads %s storage without changing the database or creating sidecars",
    async (encoding) => {
      const jwt = token();
      const { home, path, db } = await cursorDatabase(
        encoding === "text" ? jwt : Buffer.from(jwt, encoding),
      );
      db.close();
      const before = await readFile(path);
      const modified = (await stat(path)).mtimeMs;
      expect((await readCursorUsageCredential(path))?.secret).toBe(jwt);
      await assertBunCursorCredential(home, path, jwt);
      expect(await readFile(path)).toEqual(before);
      expect((await stat(path)).mtimeMs).toBe(modified);
      expect(await readdir(home)).toEqual(["state.vscdb"]);
    },
  );

  it("reads the current WAL login rather than a checkpointed former account", async () => {
    const previous = token({ sub: "previous", exp: Date.now() / 1000 + 3600 });
    const next = token();
    const { home, path, db } = await cursorDatabase(previous, true);
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.prepare("UPDATE ItemTable SET value = ? WHERE key = ?").run(
        next,
        "cursorAuth/accessToken",
      );
      const beforeDb = await readFile(path);
      const beforeWal = await readFile(`${path}-wal`);
      expect((await readCursorUsageCredential(path))?.secret).toBe(next);
      await assertBunCursorCredential(home, path, next);
      expect(await readFile(path)).toEqual(beforeDb);
      expect(await readFile(`${path}-wal`)).toEqual(beforeWal);
    } finally {
      db.close();
    }
  });

  it("does not create a missing credential store", async () => {
    const home = await directory();
    expect(await readCursorUsageCredential(join(home, "absent.db"))).toBeUndefined();
    expect(await readdir(home)).toEqual([]);
  });
});
