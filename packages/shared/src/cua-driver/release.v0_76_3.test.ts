import { describe, expect, it } from "vitest";

import {
  CUA_DRIVER_RELEASE_TAG,
  CUA_DRIVER_VERSION,
  CuaDriverArtifactUnverifiedError,
  cuaDriverReleaseTag,
  cuaDriverReleaseUrl,
  resolveCuaDriverReleaseArtifact,
  resolveCuaDriverReleaseArtifactFor,
  selectCuaDriverRelease,
  type CuaDriverKnownVersion,
  type CuaDriverRuntimeArch,
  type CuaDriverRuntimePlatform,
} from "./release";
import { CUA_DRIVER_0_38_0_ARTIFACTS } from "./release.v0_38_0";
import {
  CUA_DRIVER_0_76_3_ARTIFACTS,
  CUA_DRIVER_0_76_3_BINARY_SHA256,
  CUA_DRIVER_0_76_3_SOURCE,
} from "./release.v0_76_3";

const PLATFORMS = ["darwin", "linux", "win32"] as const;
const ARCHES = ["arm64", "x64"] as const;
const DOWNLOAD = "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.3";

const unix = (archiveName: string, sha256: string) => ({
  archiveName,
  sha256,
  binaryName: "cua-driver",
  binaryPath: ["cua-driver"],
  appPath: null,
});
const windows = (archiveName: string, sha256: string) => ({
  archiveName,
  sha256,
  binaryName: "cua-driver.exe",
  binaryPath: ["cua-driver.exe"],
  appPath: null,
});

const MAC = unix(
  "cua-driver-rs-0.76.3-darwin-universal-binary.tar.gz",
  "8539eea9a9986ae76a897b0ce0c274a922398c9eb0c49039c5c1fdd11b5860ab",
);
const EXPECTED = {
  darwin: { arm64: MAC, x64: MAC },
  linux: {
    arm64: unix(
      "cua-driver-rs-0.76.3-linux-arm64-binary.tar.gz",
      "643bdd302a45a47abc7f9d92376060f39f977ecb6d10c05c50cd0547eb263f18",
    ),
    x64: unix(
      "cua-driver-rs-0.76.3-linux-x86_64-binary.tar.gz",
      "51961012e8789e25049085e0c2190c6d2ebda5eef2b8215e4260cb7a99c020fc",
    ),
  },
  win32: {
    arm64: windows(
      "cua-driver-rs-0.76.3-windows-arm64-binary.zip",
      "7c56a0191809dc0ad43db84d7d2d4c77151236d3025cbcd9d549cd47d91e2b44",
    ),
    x64: windows(
      "cua-driver-rs-0.76.3-windows-x86_64-binary.zip",
      "be2aee04a0cb2b9167910f1a34e5a42c7d01d6493dd3123de315cd63ad0899a4",
    ),
  },
} as const;

describe("cua-driver 0.76.3 candidate release metadata", () => {
  it("keeps production pinned to 0.38.0", () => {
    expect(CUA_DRIVER_VERSION).toBe("0.38.0");
    expect(CUA_DRIVER_RELEASE_TAG).toBe("cua-driver-rs-v0.38.0");
    expect(resolveCuaDriverReleaseArtifact("darwin", "arm64")).toBe(
      CUA_DRIVER_0_38_0_ARTIFACTS.darwin.arm64,
    );
  });

  it("records the exact source commit and pre-signing executable hashes", () => {
    expect(CUA_DRIVER_0_76_3_SOURCE).toBe("c41cbc0c629bcf7eafea959a6ed4919b9717eecf");
    expect(CUA_DRIVER_0_76_3_BINARY_SHA256).toEqual({
      "darwin-universal": "a7c018d5ae5784350f6bf2d7c53e4df794731ecbb489a1d069a78f2e1ffb914d",
      "linux-arm64": "2de3ad5d2031880ba299e102d3f7363ee387f593fe6e321085fb5da9fabb64c4",
      "linux-x86_64": "d680516a3f5abb4f7ff4d840c138a04d0ea6cedb56a801621a897b03bb2089a0",
      "windows-arm64": "7f5b944353caf5a9b36e60c82544c4c7729ed5622fc92701da4575f5a3e4ea82",
      "windows-x86_64": "6227d4965e0abb8efde049f2df1e4adf1bc4cd83fde6cd81ddd0f965bf76149a",
    });
  });

  it("resolves all six runtime tuples to the exact plain-binary archives, offline", () => {
    for (const platform of PLATFORMS) {
      for (const arch of ARCHES) {
        expect(CUA_DRIVER_0_76_3_ARTIFACTS[platform][arch]).toEqual(EXPECTED[platform][arch]);
        const selection = selectCuaDriverRelease("0.76.3", platform, arch);
        expect(selection).toEqual({
          version: "0.76.3",
          tag: "cua-driver-rs-v0.76.3",
          artifact: EXPECTED[platform][arch],
          url: `${DOWNLOAD}/${EXPECTED[platform][arch].archiveName}`,
        });
        expect(Object.isFrozen(selection)).toBe(true);
        expect(
          cuaDriverReleaseUrl(
            resolveCuaDriverReleaseArtifactFor("0.76.3", platform, arch),
            "0.76.3",
          ),
        ).toBe(selection.url);
      }
    }
  });

  it("maps both macOS architectures to one universal archive and never a nested app", () => {
    expect(CUA_DRIVER_0_76_3_ARTIFACTS.darwin.x64).toBe(CUA_DRIVER_0_76_3_ARTIFACTS.darwin.arm64);
    for (const platform of PLATFORMS) {
      for (const arch of ARCHES) {
        const artifact = CUA_DRIVER_0_76_3_ARTIFACTS[platform][arch];
        expect(artifact?.appPath).toBeNull();
        expect(artifact?.archiveName).toMatch(/-binary\.(tar\.gz|zip)$/);
      }
    }
  });

  it("builds each known version's URL from its own tag", () => {
    const versions: ReadonlyArray<CuaDriverKnownVersion> = ["0.9.1", "0.38.0", "0.76.3"];
    for (const version of versions) {
      expect(cuaDriverReleaseTag(version)).toBe(`cua-driver-rs-v${version}`);
      expect(selectCuaDriverRelease(version, "linux", "x64").url).toContain(
        `/releases/download/cua-driver-rs-v${version}/`,
      );
    }
  });

  it("rejects every unsupported tuple and unknown version as unverified", () => {
    const unsupported: ReadonlyArray<readonly [string, string, string]> = [
      ["0.76.3", "freebsd", "x64"],
      ["0.76.3", "darwin", "ia32"],
      ["0.76.3", "linux", "riscv64"],
      ["0.76.3", "win32", "arm"],
      ["0.76.3", "toString", "x64"],
      ["0.76.3", "darwin", "constructor"],
      ["0.76.4", "darwin", "arm64"],
      ["latest", "linux", "x64"],
    ];
    for (const [version, platform, arch] of unsupported) {
      const resolve = () =>
        resolveCuaDriverReleaseArtifactFor(
          version as CuaDriverKnownVersion,
          platform as CuaDriverRuntimePlatform,
          arch as CuaDriverRuntimeArch,
        );
      expect(resolve).toThrow(CuaDriverArtifactUnverifiedError);
      expect(resolve).toThrow(
        `No verified Cua Driver ${version} artifact exists for ${platform}-${arch}.`,
      );
    }
  });

  it("leaves the retained 0.38.0 table and hashes untouched", () => {
    expect(resolveCuaDriverReleaseArtifactFor("0.38.0", "linux", "x64")).toMatchObject({
      archiveName: "cua-driver-rs-0.38.0-linux-x86_64-binary.tar.gz",
      sha256: "31ab9709dd91ce73677e49b9f3e75c6f0d3e4d9625c286c9e58262bfbea698dd",
    });
    expect(selectCuaDriverRelease("0.38.0", "darwin", "x64").url).toBe(
      "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.38.0/cua-driver-rs-0.38.0-darwin-universal-binary.tar.gz",
    );
  });
});
