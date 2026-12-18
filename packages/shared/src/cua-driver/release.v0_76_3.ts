import type { CuaDriverReleaseArtifact, CuaDriverReleaseTable } from "./release.types.ts";

/**
 * Driver 0.76.3 release: the upgrade CANDIDATE, not the pin. Resolvable for
 * typed qualification and rollback tests only; production keeps selecting the
 * pinned release in `release.ts` until every gate in
 * `docs/plans/2026-12-15-cua-driver-upgrade-plan.md` passes.
 *
 * Every platform uses the plain `-binary` archive (`appPath: null`). Each
 * archive also carries `cua-cursor-theme`, the SDK library, a Node runtime and
 * an ABI header; Windows adds `cua-driver-uia.exe` and Linux a Wayland helper.
 * Only the root executable is staged; no helper payload is installed.
 *
 * Archive hashes agree across the release API asset digests, `SHA256SUMS`
 * (sha256 `70f1dd8f…6e5854`), `checksums.txt` and `release-manifest.json`
 * (rechecked 2026-12-18). `cosign verify-blob` (v3.1.7) passes on 2026-12-18 for
 * `SHA256SUMS` and all five archives below: Fulcio chain to the Sigstore trust
 * root, Rekor inclusion (integrated 2026-12-15), issuer
 * `token.actions.githubusercontent.com`, identity
 * `cd-rust-cua-driver.yml@refs/tags/cua-driver-rs-v0.76.3`, repository
 * `trycua/cua` and workflow SHA equal to the source commit below. A wrong
 * identity or altered bytes fail verification.
 */
export const CUA_DRIVER_0_76_3_SOURCE = "c41cbc0c629bcf7eafea959a6ed4919b9717eecf";

/**
 * Root executable SHA-256 per archive, computed statically BEFORE host
 * signing (nothing executed). Evidence only: installation verifies the
 * archive hash, and a signed packaged copy will differ.
 */
export const CUA_DRIVER_0_76_3_BINARY_SHA256 = Object.freeze({
  "darwin-universal": "a7c018d5ae5784350f6bf2d7c53e4df794731ecbb489a1d069a78f2e1ffb914d",
  "linux-arm64": "2de3ad5d2031880ba299e102d3f7363ee387f593fe6e321085fb5da9fabb64c4",
  "linux-x86_64": "d680516a3f5abb4f7ff4d840c138a04d0ea6cedb56a801621a897b03bb2089a0",
  "windows-arm64": "7f5b944353caf5a9b36e60c82544c4c7729ed5622fc92701da4575f5a3e4ea82",
  "windows-x86_64": "6227d4965e0abb8efde049f2df1e4adf1bc4cd83fde6cd81ddd0f965bf76149a",
});

const binaryArtifact = (archiveName: string, sha256: string): CuaDriverReleaseArtifact => ({
  archiveName,
  sha256,
  binaryName: archiveName.endsWith(".zip") ? "cua-driver.exe" : "cua-driver",
  binaryPath: [archiveName.endsWith(".zip") ? "cua-driver.exe" : "cua-driver"],
  appPath: null,
});

/** One universal macOS archive (x86_64 + arm64 slices, minos 13.0) serves both architectures. */
const macArtifact = binaryArtifact(
  "cua-driver-rs-0.76.3-darwin-universal-binary.tar.gz",
  "8539eea9a9986ae76a897b0ce0c274a922398c9eb0c49039c5c1fdd11b5860ab",
);

export const CUA_DRIVER_0_76_3_ARTIFACTS: CuaDriverReleaseTable = Object.freeze({
  darwin: Object.freeze({ arm64: macArtifact, x64: macArtifact }),
  linux: Object.freeze({
    arm64: binaryArtifact(
      "cua-driver-rs-0.76.3-linux-arm64-binary.tar.gz",
      "643bdd302a45a47abc7f9d92376060f39f977ecb6d10c05c50cd0547eb263f18",
    ),
    x64: binaryArtifact(
      "cua-driver-rs-0.76.3-linux-x86_64-binary.tar.gz",
      "51961012e8789e25049085e0c2190c6d2ebda5eef2b8215e4260cb7a99c020fc",
    ),
  }),
  win32: Object.freeze({
    arm64: binaryArtifact(
      "cua-driver-rs-0.76.3-windows-arm64-binary.zip",
      "7c56a0191809dc0ad43db84d7d2d4c77151236d3025cbcd9d549cd47d91e2b44",
    ),
    x64: binaryArtifact(
      "cua-driver-rs-0.76.3-windows-x86_64-binary.zip",
      "be2aee04a0cb2b9167910f1a34e5a42c7d01d6493dd3123de315cd63ad0899a4",
    ),
  }),
});
