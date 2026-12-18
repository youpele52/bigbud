# cua-driver 0.76.3 static schema fixtures

Captured statically from the upstream source of `cua-driver-rs-v0.76.3`, tag commit [`c41cbc0c629bcf7eafea959a6ed4919b9717eecf`](https://github.com/trycua/cua/tree/c41cbc0c629bcf7eafea959a6ed4919b9717eecf/libs/cua-driver) (`refs/tags/cua-driver-rs-v0.76.3` points directly at this commit), on 2026-12-18. No 0.76.3 binary was downloaded, staged or executed for these files, and nothing was built or run from the upstream source. They are dormant, static, source-derived test fixtures, not native captures. The 0.38.0 and 0.9.1 fixtures beside this directory are unchanged.

Every upstream file was fetched from `raw.githubusercontent.com` at the pinned commit and checked against its git blob SHA in the commit's tree (`GET /repos/trycua/cua/git/trees/<commit>?recursive=1`, not truncated). Every listed blob matched.

| File                       | Content                                                                                                              | Provenance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contract-manifest.json`   | Generated portable SDK contract 0.9.0 (28 tools: input schemas, `success_output_schema`, annotations, capabilities). | `libs/cua-driver/contract/manifest.json`, git blob `2bb27c6e0abbe8c90d0232e6825ccaee8e5e137b` (162,229 bytes, SHA-256 `a17f0fe265b8f8a43e71589c485b93bc22430822fb150cd46232c7ca7fcbb156`). Reformatted by the repository formatter; the JSON value, including every number lexeme, is identical to the blob.                                                                                                                                                                                              |
| `contract-fixtures/*.json` | Upstream contract result fixtures (every file in `libs/cua-driver/contract/fixtures/`).                              | `image-result.json` blob `24e8c8428c0a4749c567cd4845c0d23658fc08a1` (309 bytes, SHA-256 `58ddb3bfec33daf589c09effe06ff2f119c5775d6432a1cb0416dca3d4ed45a6`); `session-success.json` blob `f333e3cf93f7996c2cef2eeb5681c692f5215e6e` (375 bytes, SHA-256 `983e5ce6a3e5d2e325987e368c5ad17ad15c5da3e37529560cd68041c538b119`); `tool-refusal.json` blob `409130d78f212de15be46a195147fa0890cb6f42` (384 bytes, SHA-256 `8803bfe2f05281eea2ceb331a0ced2c9e6a8ae07a359e7629467eb44dfe80796`). Byte-identical. |
| `live-schema.darwin.json`  | The advertised macOS `inputSchema`, `outputSchema` and annotations for the 15 tools of bigbud's policy v2 allowlist. | Transcribed from each tool's `ToolDef` source (per-tool path, blob and `input_schema` line recorded in the file).                                                                                                                                                                                                                                                                                                                                                                                         |

The 15 tools are `start_session`, `end_session`, `health_report`, `check_permissions`, `list_apps`, `list_windows`, `get_window_state`, `launch_app`, `bring_to_front`, `click`, `drag`, `scroll`, `type_text`, `press_key` and `hotkey`. The file's `unresolved` array is empty: every schema resolved from source.

## How `live-schema.darwin.json` was produced

The portable contract still covers only a subset of the live platform schemas (the listed tools that have a contract are `portable_subset`, except the two `canonical_runtime` session tools; `health_report`, `check_permissions`, `launch_app` and `bring_to_front` have no contract), so the live macOS schemas were transcribed from source:

1. Each tool's `input_schema: json!(...)` literal was converted to JSON by a text-only transcriber that implements Rust string escapes, line continuations, raw strings and comments. Unknown expressions abort the transcription instead of being guessed.
2. Every non-literal expression was resolved from its pinned definition and is listed in the file's `resolutions` array: `session_schema()` (now inlined by most action tools and `get_window_state`; its text is `cua_driver_contract::MULTI_CALL_SESSION_DESCRIPTION`), `element_token_schema()`, `delivery_mode_schema()`, `delivery_mode_schema_with(...)` with a string literal or `drag.rs` `DELIVERY_MODE_DESCRIPTION`, `capture_mode_schema()`, `timeout_ms_schema()`, the macOS `locked_input_schema()`, `LIST_WINDOWS_APP_FILTER_DESCRIPTION`, and the `scroll.rs` integer constants `AMOUNT_MIN`/`AMOUNT_MAX`. `get_window_state` merges `window_state_view::schema_properties()` as `extend_input_schema` does.
3. The tools/list path was re-read at 0.76.3. `ToolRegistry::tools_list` emits `ToolDef::to_list_entry` for each listable tool (`cua-driver-core/src/tool.rs` lines 396-450), which applies `advertised_runtime_input_schema` (lines 879-923). At this pin that function:
   - replaces `get_window_state.timeout_ms` with `window_timeout_schema(walk_defaults::active().resolve_timeout(None, None))`. With no saved `get_window_state.timeout_ms` this is the 1000 ms default, which is what the fixture records; a saved value changes `default` and the description.
   - adds `session` to every closed schema that lacks it.
   - adds `post_action_wait` to `click`, `drag`, `scroll`, `type_text`, `press_key` and `hotkey` (`post_action_wait.rs`; macOS only, because `SKIP_SUPPORTED = cfg!(target_os = "macos")`). This rule is new since 0.38.0.
   - adds `ui_tree_revision` to the same six action tools (`ui_tree_revision.rs`). This rule is also new since 0.38.0.
   - inserts the portable contract's `target` for the typed-target tools (`action_target.rs` `TARGETED_TOOLS`). Six of the seven are in this fixture; `move_cursor` is not in the allowlist.

   The macOS `PidOnlyWindowTargetGuard` wrapper used for registration returns the inner `ToolDef` unchanged. The session tools use their manifest schemas exactly (`ToolDef::from_contract`, `canonical_runtime`). `health_report` is the core `HealthReportTool` definition (`cua-driver-core/src/health_report.rs`); the macOS crate supplies only its provider.

4. `outputSchema` follows `cua-driver-contract` `advertised_tool_output_schema` (`lib.rs` line 346). Action tools use the shared `ActionResult` success schema, identical for every action contract in the manifest; other tools use their manifest `success_output_schema`. Either is wrapped as `{"type":"object","anyOf":[success, refusal envelope]}`, and then, new since 0.38.0, `window_id::accept_decimal_window_ids` widens every integer `window_id` or `*_window_id` property to `["integer","string"]` with pattern `^[0-9]+$`. Tools without a contract (`health_report`, `check_permissions`, `launch_app`, `bring_to_front`) advertise none (`null`).

Tool descriptions, capability tokens, risk metadata and deprecation markers are not transcribed.

### Upstream files read

All blobs verified against the pinned tree. Paths are relative to `libs/cua-driver/rust/crates/`.

| Path                                                 | Blob                                       | Bytes   | SHA-256                                                            |
| ---------------------------------------------------- | ------------------------------------------ | ------- | ------------------------------------------------------------------ |
| `cua-driver-core/src/tool.rs`                        | `760be90b8681b0b8c9288fadec1d9c463e234bae` | 390,503 | `c61801c1244e50c691c8400ec29a01a92137cf96200b631205deb3baf383598f` |
| `cua-driver-core/src/tool_schema.rs`                 | `cf6b0c5fedb4bee18e1189f3777913c6eb3435e2` | 19,142  | `8c6654475671395188bb9e44538d124103df6c69e0c19e2167085f36dfce5471` |
| `cua-driver-core/src/tool_args.rs`                   | `20c27d1ef5dc12241c5ba2bda48f8b3c6338c889` | 27,651  | `3c80c229dad07779a5dc9012957b0c8bef5da8a017cabbc0c22433e566cbabc8` |
| `cua-driver-core/src/capture_mode.rs`                | `7740577192d3d5a92ee3145206484e39d641526c` | 2,683   | `a14b9a7df546cd928843a7bb04152aa261f8e08ca134e5b86160f907125e143a` |
| `cua-driver-core/src/window_state_view.rs`           | `e95c9ac684d096032b3ec711297cd3027d59d0d3` | 79,753  | `e7627a04080b20de41aaf6108dfba4e3e1ff4707057e7f70ebf0904c60e3bdff` |
| `cua-driver-core/src/session_tools.rs`               | `43c8e21614a908be648836bab1c23c109cefe23c` | 29,527  | `e2c326ee2c95b237854fc818053363c4c370fc0cfdba6136821e1ba4a48ba1e0` |
| `cua-driver-core/src/health_report.rs`               | `8961decd9dba955af7bd5a751aa125a233b0970c` | 38,065  | `b1ac2f390870e1a23cdc25e7c3f4f74e43376035fbc9c75e73e08815cf947732` |
| `cua-driver-core/src/post_action_wait.rs`            | `1f9b40dae2125da7bf65cfa4ff7a7105adebd9a7` | 5,323   | `f2d504ec1721c7a2ce9a11fb07fd0aad1d4a000ff22c1bb0f3ae167d13d661c3` |
| `cua-driver-core/src/ui_tree_revision.rs`            | `d8bc96e4ed9101225fdb6adb864bdcaea30d5de4` | 14,048  | `4bf31009599bb551993b685e66fe2bae01551730279e29e4e7fab4e0123eb947` |
| `cua-driver-core/src/action_target.rs`               | `3d125adba45ba913ebeadad3044bdd19e9e028f6` | 10,828  | `1b716d0bc89077fce17a6682e6f3263a741eb666f2e12adf8ef150130d4ca73f` |
| `cua-driver-core/src/walk_defaults.rs`               | `6e51d4d8f397b941c3ef0d59f5b32d9d7d6e2d86` | 18,604  | `f1900f980eeb348132c7643c67e306f0a42f41e1249f06437af4bcbeca26ffc6` |
| `cua-driver-core/src/window_target.rs`               | `2b40cee2a4ddc169ba9436693d58193de6f5a010` | 36,110  | `7d70e62a1f7f86736f5f15d9d7ba98f14e5fcca28913ea6428b2a668a5d22eff` |
| `cua-driver-core/src/deprecation.rs`                 | `96c75fcad5508458a766ed2890ffab88c4af0a6f` | 3,675   | `1657b75fed0ddd074aeb936fc88450d097e989c81bd2ec5378c23691078fe59b` |
| `cua-driver-contract/src/lib.rs`                     | `d2407991d6eb128b6013e5747e86b09abf3563aa` | 30,454  | `777830a881491dbbd1954d3a3231c91f2b88d1fa3ba2f45c3d5d6e7220de926b` |
| `cua-driver-contract/src/inputs.rs`                  | `d211ed30de53e296f69700d4c83784300a4d728c` | 55,230  | `24d989be6d3c83fca870dc2351eda924472906f64a8c2a6962030cd3924051fb` |
| `cua-driver-contract/src/outputs.rs`                 | `84935a492588de2abf52c1fd0017e4e58a58d69b` | 49,840  | `d75db62c44dfeb9ced8172991a5fb46589a5635069add04d166b4ae281068cd2` |
| `cua-driver-contract/src/window_id.rs`               | `cfd10e6ae671b4e9fd79c82e73ace2850c517100` | 9,256   | `751a8b54b259fc4b08a3faff4e8fcd250eae4aa2a5233983803d593ae9876eb3` |
| `cua-driver-contract/src/desktop.rs`                 | `4d679b5439b3ac86c4e28d59b7a544110e58f606` | 11,408  | `9b301dd9d02830ece4242f33f17d05a2c6a603353c7ee711606afda41d943dcf` |
| `platform-macos/src/tools/mod.rs`                    | `f06ea88eee03fef49020243fbb71dfa48fa93a58` | 92,729  | `30e4a1287967574874d87c37d9fce654530961bb0c670d9cba48ff935d5af9e9` |
| `platform-macos/src/tools/bring_to_front.rs`         | `2c6288c5b5f2ccdbeb6d58760288436bc2ca00ae` | 47,681  | `f90d79770fde8f91da55e85fa926cd72e48a24e6a15e93773c11d7099f0f3708` |
| `platform-macos/src/tools/check_permissions.rs`      | `5584c75f3f2a791acf94fb730a7646d0e32659f3` | 40,967  | `96b480510c2301598078bb1d2fc97c1bf882e4a40654235ff4de54491363221d` |
| `platform-macos/src/tools/click.rs`                  | `86cb110122098c8a17c646606d97ee20ed43f501` | 173,820 | `8650d10484b4a496cf7727cb0649285eeb5dd8a335d794e3466d3af99d8dcdc9` |
| `platform-macos/src/tools/drag.rs`                   | `9ac31156ab2f3661219b799cfb2b311f41097fee` | 43,768  | `74af74ae45573c1a809479abf2807e89e797c48ce2de6961ec8c103a391b6c23` |
| `platform-macos/src/tools/get_window_state.rs`       | `af617fc7baf7fe1cd914095e2fb97db82654a132` | 116,514 | `8bdc2c8b55e9985d692b9c50c1381b665c3d3553082fed4be3b99ae17150a202` |
| `platform-macos/src/tools/hotkey.rs`                 | `3fa79c8e0a5483b7092ce9a1e125d567d09cad11` | 32,218  | `821d8b71cef6b70b1da09e79d3387778401df8bead1b0794132f0a9b043beeab` |
| `platform-macos/src/tools/launch_app.rs`             | `ab4e71737678226e051728aa3f15e215ad646247` | 42,663  | `31630a246907ce2dac02a66dde8781327c9a6e68c48866094340caa111927aa6` |
| `platform-macos/src/tools/list_apps.rs`              | `72240d79a5ccbb1d3e0bdcf5e3fce629c0771137` | 5,503   | `708eb77e4179f6b9897b49a465e939e7d0c99a20fb032f297e66bb8626cf4978` |
| `platform-macos/src/tools/list_windows.rs`           | `0cce97fad915f9777784aa245d3e16c96c8f0629` | 10,803  | `e496a146c2e615c2a63f14b3e2b39f7a1c5b677b24a4fc821736d8c546348b7b` |
| `platform-macos/src/tools/press_key.rs`              | `99234cbf4e1033202d5c318f166dd3cb43a54025` | 43,728  | `745591f2d8212459b7deb38258d1fff82eb29d740a7ceca97c04e0e9ee25d5c3` |
| `platform-macos/src/tools/scroll.rs`                 | `7430a4f026cf0036cbe5dd63d9182843e2491fc5` | 43,508  | `be9bde717cefa1869da8093d40f7e5c79a83feeacd64de0578c791050385246b` |
| `platform-macos/src/tools/type_text.rs`              | `d988402ac8061a9444479e37eb49697a498258f6` | 166,525 | `69f2b2c1a58581549485cb4fd26dfbca5e01f4341d558bc419118baa1bbc308d` |
| `platform-macos/src/tools/get_accessibility_tree.rs` | `a1a04b3a1929dabe775a83e5d2b3ed512bd5b60c` | 3,700   | `a5bb47ed60d3b437667e51bf16cf3b4dcd889bba22d15f1a587a0ee1081cab99` |

## Tools excluded by policy v2

`get_session_state` and `get_accessibility_tree` are excluded by bigbud's policy v2 and are not in `live-schema.darwin.json`.

- `get_session_state` no longer exists at this pin. It is not in the manifest, not registered by `register_session_tools`, and has no `ToolDef` anywhere in `libs/cua-driver`. Upstream removed it in 0.48.0 (`rust/CHANGELOG.md`; `contract/README.md`, blob `4d31793688c8bbb00a0d4112b57f2e5f939eb36d`), and `rust/crates/cua-driver/tests/removed_tool_docs_test.rs` pins its removal. `get_session` is its documented replacement.
- `get_accessibility_tree` still exists. `platform-macos/src/tools/get_accessibility_tree.rs` defines it and macOS `register_all` registers it, but `cua-driver-core/src/deprecation.rs` marks it deprecated (replacement: `list_windows`, `list_apps` and `get_window_state`).

## Caveats

- These are static, source-derived fixtures, not native captures. Unlike 0.38.0, no approved probe of a real 0.76.3 executable exists to cross-check them, so the transcription has not been compared with a live `tools/list` or `describe` output.
- The fixture assumes the checked-in `contract/manifest.json` matches the contract crate at the pin. Upstream's `cua-contract-gen --check` enforces that, but it was not run here.
- `get_window_state.timeout_ms` assumes no saved walk default. `tools/list` also omits any tool that a configured managed or user permission policy makes unlistable (`policy::is_tool_listable`). The fixture assumes no such policy.
- They qualify no platform. Windows and Linux live schemas are not captured.
- Live capture and target-by-target sanitized recordings are Phase 6 work and need separate approval.
