/** Checked-in loader policy for the remote backend executable graph (reviewed 17 Nov 2026).
 * Every entry is a reviewed exception. After a dependency or bundle change, run
 * `bun run remote-backend-graph --list-loader-sites ...` to print the member and hash of each
 * unreviewed site, review the code, then update the entry. A hash pins the whole bundle region
 * or file, so unrelated edits inside the same region also need a fresh review. Region hashes
 * cover a canonical text that ignores consistent renaming of bindings (see
 * `build-remote-backend-graph.regionHash.ts`). On 18 Nov 2026 the canonicalization was extended
 * to unsuffixed region-declared names and every region pin was re-pinned: each region's canonical
 * text from the reviewed M1 build (whose raw text matched the earlier pins) equals the canonical
 * text of a clean HEAD build, byte for byte. Later on 18 Nov 2026 file bindings referenced from a
 * region were relabelled by first appearance instead of by spelling, because rolldown renames
 * them between builds (`process$1` ↔ `ob`); the six regions that refer to file bindings were
 * re-pinned after checking that their new canonical text is the reviewed canonical text with only
 * those labels renamed. On 18 Nov 2026 the server build moved to rolldown 1.1.5 and the msgpackr
 * `unpack.js`/`struct.js` and Claude agent SDK regions were re-pinned after a security re-review
 * of the rc.3 and 1.1.5 builds: msgpackr only splits declarator lists (and gains a `@__PURE__`
 * comment); the SDK region only drops dead code, inlines single-use values and folds calls to
 * empty functions, and every loader site keeps the same arguments resolving to the same bindings
 * (docs/reports/2026-11-18-tsdown-rolldown-1.1.5.md, "Security re-review"). On 4 Dec 2026 the
 * Claude agent SDK region was re-pinned: the terminal hook title lookup's lazy `getSessionInfo`
 * import keeps the SDK's session-transcript reader and its schema validators, which the bundle
 * used to drop as dead code. The SDK version is unchanged (0.3.310), and the region keeps the
 * same four loader sites with the same arguments; it adds no `eval`, `import()`, `require` or
 * `Function` call. On 24 Dec 2026 the Claude agent SDK region was re-pinned: the private Claude
 * route imports `createSdkMcpServer` and `tool`, which keeps the SDK's in-process MCP server that
 * the bundle used to drop as dead code. Building without that one import reproduces the previous
 * pin exactly; with it the region only gains lines, and the three loader sites keep their
 * arguments. The SDK version is unchanged (0.3.352). The same review added `zod/v4/core/util.js`
 * and `@effect/platform-node/dist/internal/http.js`, both newly reached with a loader site. */
const loader = (member: string, sha256: string, reason: string, roots: string[] = []) => ({
  member,
  sha256,
  reason,
  roots,
});
const pi = "node_modules/@earendil-works/pi-coding-agent/dist/bundle";

export const BACKEND_GRAPH_LOADER_POLICY_DATA = {
  revision: 1,
  createRequireShim: "import.meta.url-only",
  reviewedDynamicLoaders: [
    // bigbud bundle regions named by the M1 plan.
    loader(
      "src/provider/Layers/Copilot/Runtime.executable.ts",
      "b35e5d9cd85e736a276f13728aeb3ce439965119671b56e964bcf91cc533a2db",
      "Locates the Copilot SDK platform runtime package beside the graph's @microsoft/copilot-sdk; npm-shim fallback is Windows-only.",
    ),
    loader(
      "src/provider/Layers/Copilot/Adapter.types.cli.ts",
      "62eac376922599fb7352822a3dc7ba90697e1c87de474842c10221ae38b6e1c0",
      "Resolves the optional standalone @github/copilot CLI; absent from the graph, so the caught failure falls back to the SDK runtime.",
    ),
    loader(
      "src/provider/Layers/Pi/Cli.ts",
      "9c4de83408a1f05438f604e1bad40fb9ceb323e939b5cfba0da90e8cb10b86e3",
      "Finds the bundled Pi CLI beside its rpc-entry export and spawns it with the graph's private Node.",
      ["node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"],
    ),
    // Inlined third-party regions of the server bundle.
    loader(
      "msgpackr/unpack.js",
      "15bff2e606ca40b410bb609715fd83f0819ef28f342a8e43356d8dd278645226",
      "msgpackr record readers generated from decoded field names; generates object literals, loads no modules.",
    ),
    loader(
      "msgpackr/struct.js",
      "786e8edea024ebddc826226c8b8f923c4c2e21bcfe0d8777dcf738e9b07de0be",
      "msgpackr struct accessor code generation and a CSP probe; loads no modules.",
    ),
    loader(
      "node-gyp-build-optional-packages/node-gyp-build.js",
      "c5cbd62e7396425edd527aedce61cc5bb2ce7187f7d642a86d5b7112817b84d0",
      "msgpackr's optional msgpackr-extract native lookup; the package is absent and msgpackr falls back to JavaScript.",
    ),
    loader(
      "@anthropic-ai/claude-agent-sdk/sdk.mjs",
      "40d56ea420313e8c3eb28f47ed016fe932ca48b783f8e5f1d6bdf294170d0aa1",
      "Claude Agent SDK 0.3.352: AJV validator codegen, an empty JIT probe, and a native CLI lookup used only without pathToClaudeCodeExecutable (absent here, typed error).",
    ),
    loader(
      "zod/v4/core/util.js",
      "bafd4f0c617a59bcfa9dccda10df8837e42302db8c2b007eaac23a504b82247a",
      "zod's JIT probe: an empty Function call inside try/catch that only tests whether code generation is allowed; loads no modules.",
    ),
    loader(
      "@effect/platform-node/dist/internal/http.js",
      "5a3ca18de9fb84a817c2be150a5c9f7799a6b1f804caa36d7f2cc12b07d5d083",
      "Effect's Node HTTP server requires the built-in node:http by constant specifier; its created require is used for nothing else.",
    ),
    // Pi closure, reached through the reviewed Pi CLI root and its rpc-entry export.
    loader(
      `${pi}/chunks/chunk-GY4LWJZJ.js`,
      "b3e7b4571c2654e0a464f1375658443fc4c9a8836664e2640d8b2b69ff335b10",
      "Pi provider authentication reads node:fs/promises and node:os through its lazy Node import.",
    ),
    loader(
      `${pi}/chunks/chunk-INODY4DR.js`,
      "43ad5faac32a69008fb0dce842f6fce14e2cca7f80328e5bcdc317e1130cb73c",
      "Pi browser-safe AI layer imports node:fs, node:os and node:path by constant specifier.",
    ),
    loader(
      `${pi}/chunks/chunk-WBFRACXY.js`,
      "81a5e6342cff34822101d6457a5e0cead792d636b2f29c68da3723cb47a82c52",
      "Pi TUI clipboard/X11 platform helper selection; target addon listed below, failures caught.",
    ),
    loader(
      `${pi}/chunks/chunk-NNJPE6BD.js`,
      "6e954cae913fb5ef90ad978795aefb2e77bb974fe21d16ebad6441c01bf9e3c4",
      "Pi Bedrock and OAuth loaders use module-relative URLs for fixed provider modules.",
    ),
    loader(
      `${pi}/chunks/chunk-A6IMDCBN.js`,
      "2175d4ef778df5a818e2a7a6a167f53d594c4d704a1b38a0589bee58a5f5abe6",
      "Pi extension resolver chooses fixed workspace entries or Pi agent, TUI and AI package exports.",
    ),
    loader(
      `${pi}/chunks/jiti-loader-GL4HJFAD.js`,
      "be2d0f1bb460e726bf4e1df1c0d20955f673f1ffa192435fd65440aa6073f38f",
      "Pi's bundled jiti loads user-configured extensions from the user's paths, by design outside the graph.",
    ),
    loader(
      "node_modules/jiti/lib/jiti.cjs",
      "a80e7f04d21d4ef5c540287e41d6ab36dbff73132620e1894cd83425bb1e62a7",
      "jiti native-import bridge for user extension modules.",
    ),
    loader(
      "node_modules/jiti/dist/jiti.cjs",
      "a0b3b8d5e06a0519c66b62179e29200533057920f6f11370546e979dacd24c49",
      "jiti require factory for user extension modules.",
    ),
    loader(
      "node_modules/@silvia-odwyer/photon-node/photon_rs.js",
      "d60656705f0d59baa79e36b0381eb023f1864eeb57e92956cf21dcd9fb8f879f",
      "wasm-bindgen glue: the WebAssembly module asks JS to evaluate fixed snippets; loads no modules.",
    ),
    // Copilot SDK dependency koffi selects its platform package and addon at runtime.
    loader(
      "node_modules/koffi/src/koffi/index.cjs",
      "61ff60d87b59b45dffb20c4969f838f6d1452c828ddb37a6ca84a7f9920495ae",
      "koffi loads @koromix/koffi-<platform> by computed name; only the target package is installed.",
    ),
    loader(
      "node_modules/@koromix/koffi-linux-arm64/index.js",
      "868dd922bcd130f676694a6d8aadd5abc8023df3f3fb1d1cc3693db085d4d5ae",
      "koffi platform package picks its glibc or musl koffi.node; the glibc addon is listed, musl is pruned.",
    ),
    loader(
      "node_modules/@koromix/koffi-linux-x64/index.js",
      "fbe4d645feb0d4232176a3352a2ac6bd145fc496af7ebc2b86cae793cb778b11",
      "koffi platform package picks its glibc or musl koffi.node; the glibc addon is listed, musl is pruned.",
    ),
  ],
  absentOptionalExternals: [
    // Decision 4: no node-pty or Playwright in the remote graph; their callers are lazy.
    "node-pty",
    "playwright",
    "playwright-core",
    // Bun-only Effect adapters and worker, selected only when `process.versions.bun` is set.
    "@effect/*-bun",
    "./BunSqliteReadWorker.ts",
    // Optional accelerators loaded inside try/catch with pure-JS fallbacks.
    "msgpackr-extract",
    "bufferutil",
    "utf-8-validate",
    // The standalone Copilot CLI package; the graph ships the SDK runtime instead.
    "@github/copilot",
    // koffi names every platform package; npm installs only the target's.
    "@koromix/koffi-*",
    // Pi's bundled jiti copy points at jiti's own dist layout; used only to transpile user
    // TypeScript extensions, inside a lazy loader.
    "../dist/babel.cjs",
  ],
  nativeAddons: (["aarch64", "x86_64"] as const).flatMap((cpu) => {
    const target = `${cpu}-unknown-linux-gnu` as const;
    const npm = cpu === "aarch64" ? "arm64" : "x64";
    return [
      {
        pkg: `@microsoft/copilot-sdk-linux-${npm}`,
        target,
        path: `node_modules/@microsoft/copilot-sdk-linux-${npm}/prebuilds/linux-${npm}/runtime.node`,
      },
      {
        pkg: `@koromix/koffi-linux-${npm}`,
        target,
        path: `node_modules/@koromix/koffi-linux-${npm}/linux_${npm}/koffi.node`,
      },
      {
        // Needs libxcb at load time; pi-tui catches the failure on headless hosts.
        pkg: "@earendil-works/pi-tui",
        target,
        path: `node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-${npm}/linux-platform-x11.node`,
      },
    ];
  }),
};
