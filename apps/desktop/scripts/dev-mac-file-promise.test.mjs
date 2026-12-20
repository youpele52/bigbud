import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { MAC_FILE_PROMISE_SOURCES } from "../native/macFilePromiseSources.mjs";
import {
  MAC_FILE_PROMISE_ADDON,
  MAC_FILE_PROMISE_INPUTS,
  macFilePromiseAddonIsStale,
  prepareDevMacFilePromise,
} from "./dev-mac-file-promise.mjs";

const nativeDir = "/repo/apps/desktop/native";
const addon = join(nativeDir, MAC_FILE_PROMISE_ADDON);

/** A fake clock of file mtimes: inputs at 100 unless overridden, addon as given. */
function times(addonMtime, overrides = {}) {
  return (path) => {
    if (path === addon) return addonMtime;
    const name = path.slice(nativeDir.length + 1);
    if (name in overrides) return overrides[name];
    return MAC_FILE_PROMISE_INPUTS.includes(name) ? 100 : undefined;
  };
}

function deps(overrides = {}) {
  return {
    platform: "darwin",
    arch: "arm64",
    build: vi.fn(() => ({ status: 0 })),
    mtimeMs: times(undefined),
    rename: vi.fn(),
    list: vi.fn(() => []),
    remove: vi.fn(),
    warn: vi.fn(),
    pid: 42,
    ...overrides,
  };
}

describe("macOS file-promise addon staleness", () => {
  it("is stale when the addon is missing", () => {
    expect(macFilePromiseAddonIsStale(nativeDir, { mtimeMs: times(undefined) })).toBe(true);
  });

  it("is fresh when the addon is at least as new as every input", () => {
    expect(macFilePromiseAddonIsStale(nativeDir, { mtimeMs: times(100) })).toBe(false);
    expect(macFilePromiseAddonIsStale(nativeDir, { mtimeMs: times(200) })).toBe(false);
  });

  it.each(MAC_FILE_PROMISE_INPUTS)("is stale when %s is newer than the addon", (input) => {
    const mtimeMs = times(200, { [input]: 201 });
    expect(macFilePromiseAddonIsStale(nativeDir, { mtimeMs })).toBe(true);
  });

  it("is stale when an input cannot be read", () => {
    const mtimeMs = times(200, { "macosFilePromise.delegate.h": undefined });
    expect(macFilePromiseAddonIsStale(nativeDir, { mtimeMs })).toBe(true);
  });

  it("tracks every native source and header the addon is compiled from", () => {
    const realNativeDir = join(dirname(fileURLToPath(import.meta.url)), "../native");
    // Other native targets (voice delivery) share the folder; only the addon's own files count.
    const compiled = readdirSync(realNativeDir).filter((name) =>
      /^macosFilePromise(\.[A-Za-z]+)?\.(mm|h)$/.test(name),
    );
    expect(compiled.length).toBeGreaterThan(0);
    expect(MAC_FILE_PROMISE_INPUTS).toEqual(expect.arrayContaining(compiled));
  });

  it("compiles every native source, so none is missing when the addon loads", () => {
    const realNativeDir = join(dirname(fileURLToPath(import.meta.url)), "../native");
    const sources = readdirSync(realNativeDir).filter((name) => name.endsWith(".mm"));
    expect(sources.length).toBeGreaterThan(0);
    expect(MAC_FILE_PROMISE_SOURCES.toSorted()).toEqual(sources.toSorted());
  });
});

describe("dev macOS file-promise addon build", () => {
  it.each(["linux", "win32"])("does nothing on %s", (platform) => {
    const input = deps({ platform });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("skipped");
    expect(input.build).not.toHaveBeenCalled();
    expect(input.warn).not.toHaveBeenCalled();
  });

  it("builds a missing addon with node and publishes it by rename", () => {
    const input = deps();
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("built");
    expect(input.build).toHaveBeenCalledWith(
      "node",
      [join(nativeDir, "buildMacFilePromise.mjs"), `${addon}.42.tmp`, "arm64"],
      expect.objectContaining({ cwd: "/repo/apps/desktop" }),
    );
    expect(input.rename).toHaveBeenCalledWith(`${addon}.42.tmp`, addon);
    expect(input.warn).not.toHaveBeenCalled();
  });

  it("does not rebuild a fresh addon", () => {
    const input = deps({ mtimeMs: times(100) });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("fresh");
    expect(input.build).not.toHaveBeenCalled();
  });

  it("warns, keeps the previous addon and continues when the build fails", () => {
    const input = deps({ build: vi.fn(() => ({ status: 1 })) });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("failed");
    expect(input.rename).not.toHaveBeenCalled();
    expect(input.remove).toHaveBeenCalledWith(`${addon}.42.tmp`);
    expect(input.warn).toHaveBeenCalledWith(expect.stringContaining("[finder-drag]"));
    expect(input.warn).toHaveBeenCalledWith(expect.stringContaining("is unavailable"));
  });

  it("says it is using the previously built addon when a rebuild fails", () => {
    const input = deps({
      build: vi.fn(() => ({ status: 1 })),
      mtimeMs: times(100, { "macosFilePromise.mm": 101 }),
    });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("failed");
    expect(input.warn).toHaveBeenCalledOnce();
    expect(input.warn).toHaveBeenCalledWith(
      expect.stringContaining("Using the previously built addon"),
    );
    expect(input.warn).not.toHaveBeenCalledWith(expect.stringContaining("is unavailable"));
  });

  it("removes the staged addon and warns when publishing it by rename fails", () => {
    const input = deps({
      rename: vi.fn(() => {
        throw new Error("EPERM rename");
      }),
    });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("failed");
    expect(input.remove).toHaveBeenCalledWith(`${addon}.42.tmp`);
    expect(input.warn).toHaveBeenCalledOnce();
    expect(input.warn).toHaveBeenCalledWith(expect.stringContaining("EPERM rename"));
  });

  it("sweeps staged addons left by earlier builds before building", () => {
    const list = vi.fn(() => [
      MAC_FILE_PROMISE_ADDON,
      `${MAC_FILE_PROMISE_ADDON}.7.tmp`,
      `${MAC_FILE_PROMISE_ADDON}.99.tmp`,
      "macosFilePromise.mm",
      "other.node.7.tmp",
    ]);
    const input = deps({ list });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("built");
    expect(list).toHaveBeenCalledWith(nativeDir);
    expect(input.remove.mock.calls).toEqual([[`${addon}.7.tmp`], [`${addon}.99.tmp`]]);
    expect(input.remove.mock.invocationCallOrder[1]).toBeLessThan(
      input.build.mock.invocationCallOrder[0],
    );
  });

  it("still builds when the sweep cannot list or remove staged addons", () => {
    const unlistable = deps({
      list: vi.fn(() => {
        throw new Error("EACCES");
      }),
    });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", unlistable)).toBe("built");

    const stuck = deps({
      list: vi.fn(() => [`${MAC_FILE_PROMISE_ADDON}.7.tmp`]),
      remove: vi.fn(() => {
        throw new Error("EBUSY");
      }),
    });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", stuck)).toBe("built");
    expect(stuck.warn).not.toHaveBeenCalled();
  });

  it("does not sweep when the addon is fresh", () => {
    const input = deps({ mtimeMs: times(100) });
    prepareDevMacFilePromise("/repo/apps/desktop", input);
    expect(input.list).not.toHaveBeenCalled();
  });

  it("warns and continues when the compiler cannot be started or throws", () => {
    const missing = deps({ build: vi.fn(() => ({ status: null, error: new Error("ENOENT") })) });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", missing)).toBe("failed");
    expect(missing.warn).toHaveBeenCalledWith(expect.stringContaining("ENOENT"));

    const throwing = deps({
      build: vi.fn(() => {
        throw new Error("spawn exploded");
      }),
    });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", throwing)).toBe("failed");
    expect(throwing.warn).toHaveBeenCalledWith(expect.stringContaining("spawn exploded"));
  });

  it("refuses an architecture the addon is not built for", () => {
    const input = deps({ arch: "ia32" });
    expect(prepareDevMacFilePromise("/repo/apps/desktop", input)).toBe("failed");
    expect(input.build).not.toHaveBeenCalled();
    expect(input.warn).toHaveBeenCalledOnce();
  });
});
