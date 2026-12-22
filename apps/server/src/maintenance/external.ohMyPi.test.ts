import * as Effect from "effect/Effect";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkExternal } from "./external.ts";
import { upgradeOhMyPi } from "./external.ohMyPi.ts";
import { program, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";

const exec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: exec }),
}));

describe.skipIf(process.platform === "win32")("standalone oh-my-pi maintenance", () => {
  let home: string;
  let row: Installation;
  let owner: Owner;
  let version: string;
  let check: string;
  let update: () => void;
  const upgrade = () => upgradeOhMyPi(owner, row, async () => true, "operation");
  const probe = () => checkExternal(owner, row, true);
  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "omp-update-")));
    const bin = join(home, ".local/bin");
    const path = join(bin, "omp");
    await mkdir(bin, { recursive: true });
    await writeFile(path, Buffer.from("7f454c46", "hex"), { mode: 0o755 });
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", bin);
    version = "19.8.8";
    check = "Current version: 19.8.8\nNew version available: 19.8.9";
    update = () => {
      version = "19.8.9";
    };
    exec.mockReset().mockImplementation(async (file: string, args: string[]) => {
      expect(file).toBe(path);
      if (args.join(" ") === "--version") return { stdout: `omp/${version}` };
      if (args.join(" ") === "update --check") return { stdout: check };
      expect(args).toEqual(["update"]);
      update();
      return { stdout: "" };
    });
    row = { evidence: "inventory", program: program("ohMyPi", "oh-my-pi", { path }) };
    owner = {
      policy: { read: Effect.succeed({ items: new Map() }), checkedOffer: () => Effect.void },
      serverSettings: {
        getSettings: Effect.succeed({ providers: { ohMyPi: { binaryPath: "omp" } } }),
      },
      external: new Map([["ohMyPi", row]]),
      registry: { refresh: vi.fn(() => Effect.succeed([])) },
      reserve: vi.fn(async () => true),
      release: vi.fn(async () => {}),
    } as unknown as Owner;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  it("only offers manual updates and refreshes discovery after verifying the selected binary", async () => {
    await probe();
    expect(row.program).toMatchObject({
      installed: version,
      available: "19.8.9",
      canUpdate: true,
      canToggle: false,
    });
    expect(await upgrade()).toBe("verified");
    expect(owner.registry.refresh).toHaveBeenCalledWith("ohMyPi");
    expect(row.program).toMatchObject({ installed: "19.8.9", available: null, canUpdate: false });
    expect(owner.release).toHaveBeenCalledOnce();
  });
  it("checks package launches without granting updates", async () => {
    const src = join(home, "node_modules/@oh-my-pi/pi-coding-agent/src");
    await mkdir(src, { recursive: true });
    const target = join(src, "cli.ts");
    await writeFile(target, "", { mode: 0o755 });
    await rm(row.program.path!);
    await symlink(target, row.program.path!);
    await probe();
    expect(row.program).toMatchObject({
      available: "19.8.9",
      canUpdate: false,
      installer: "External package",
    });
  });
  it("does not run update commands for an unknown launcher", async () => {
    await writeFile(row.program.path!, "#!/bin/sh");
    await probe();
    expect(row.program).toMatchObject({ status: "Manual update", canUpdate: false });
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it("rejects a changed offer before mutation", async () => {
    await probe();
    check = check.replace("19.8.9", "19.9.0");
    expect(await upgrade()).toBe("rejected");
    expect(version).toBe("19.8.8");
  });
  it("defers while the session gate is busy", async () => {
    await probe();
    vi.mocked(owner.reserve).mockResolvedValue(false);
    expect(await upgrade()).toBe("deferred");
    expect(exec).toHaveBeenCalledTimes(2);
  });
  it("rejects a second PATH installation taking precedence", async () => {
    await probe();
    await writeFile(join(home, "omp"), "", { mode: 0o755 });
    vi.stubEnv("PATH", `${home}:${process.env.PATH}`);
    expect(await upgrade()).toBe("rejected");
    expect(exec).toHaveBeenCalledTimes(2);
  });
  it.each(["Current channel: canary", "Pinned", "managed by mise"])(
    "does not offer an update for %s",
    async (reason) => {
      check += `\n${reason}`;
      await probe();
      expect(row.program).toMatchObject({ status: "Manual update", canUpdate: false });
    },
  );
  it("does not report a failed network check as current", async () => {
    exec
      .mockResolvedValueOnce({ stdout: `omp/${version}` })
      .mockRejectedValueOnce(new Error("offline"));
    await probe();
    expect(row.program).toMatchObject({ status: "Check unavailable", canUpdate: false });
  });
  it.each(["failed", "stale"])("requires recheck after a %s update", async (outcome) => {
    await probe();
    update = () => {
      if (outcome === "failed") throw new Error("offline");
    };
    expect(await upgrade()).toBe("uncertain");
    expect(owner.release).toHaveBeenCalledOnce();
    expect(row.program).toMatchObject({ installed: "19.8.8", canUpdate: false });
  });
});
