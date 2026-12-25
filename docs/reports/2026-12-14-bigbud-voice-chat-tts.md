# bigbud voice — chat readback evidence

14 December 2026 · [Implementation plan](../plans/2026-12-14-bigbud-voice-chat-tts-plan.md)

## What to try

Open **Settings → Voice → Activate bigbud voice**. Activation turns on both **Dictation** and **Read assistant replies**. Turn either off independently. Existing enabled profiles keep dictation but wait for an explicit readback choice before making sound. Pick an installed voice, preview it with a fixed sentence, and start a new chat turn. No microphone permission or recognition model is required to listen. No weights are bundled or automatically installed.

**Full response** is the default. It reads assistant prose while new chat replies arrive. Code, paths and URLs are opt-ins. The terminal, tools and user events are not readback sources; logs or commands the assistant has itself rewritten as prose are not necessarily distinguishable from ordinary prose. Replay is a deliberate action on an eligible completed assistant message. Stop cancels the job. Beginning dictation waits for playback termination; the previous speech is not resumed automatically.

**Summary** waits for successful settlement and reads only the resulting short recap. The current supported selection is **Settings → AI → Text generation model** with Codex configured for a verified local Ollama model. There is no additional confirmation. The private desktop channel checks the local destination, uses a separate generation request and never substitutes an elevator summary or the original text. Failures are silent except for an actionable status. No actual provider requests were made in validation; provider tests used synthetic replies and fake adapters.

## Constraints and decisions

- The existing Rust crate and executable own text segmentation, filtering and OS speech through `--tts`. The desktop controls process lifetime and active document ownership. The renderer only forwards eligible live assistant data or explicit replay. Local preferences migrate to a single guarded v3 write for both capabilities; do not overwrite that profile with an older client. Back it up and use the explicit disabled legacy export if downgrading.
- The installed-voice path uses Apple's AVFoundation, Windows WinRT or `/usr/bin/espeak-ng` on Linux. No general Speech Dispatcher or cloud fallback. Only synthesis engines available on the current system can work. Process-level completion does not prove sound was audible or that every OS voice is offline in every configuration.
- Current limits: 64 KiB of UTF-8 input to the live reader and 32 KiB for the local summary request. Long replies, contradictory rewrites and incomplete or stale turns may stop rather than repeat or speak a misleading preview. Cross-device continuity, paged long-form reading and signed-package hardware qualification are not established.
- The requested remote generation path was blocked by the execution environment. This implementation cannot automatically forward private replies to a remote text provider. A remote model selection does not authorize or trigger fallback.
- The execution environment also blocked integration of the external sherpa-onnx native runtime. The six evaluation archives and English lexicon matched upstream SHA-256 metadata and were removed from the job directory. None was executed, extracted, benchmarked or added to the app. No neural TTS download catalog is enabled. The [candidate list and license gates](../plans/2026-12-14-bigbud-voice-chat-tts-plan.md#downloadable-inference-research) remain follow-up work; the cap is ten. STT downloads remain initiated by explicit user actions only.

## Review and fixes

1. The first independent review identified two playback defects. macOS now checks the OS language preference against eligible installed voices before exact/base-locale fallback. Pause now finishes the current phrase and retains its byte offset; Stop and microphone capture still interrupt immediately. Tests cover preferred/unavailable choices, pausing during a phrase, rapid resume and stopping while paused. A real release-helper trial with a default voice spoke the completed first sentence and waited on the incomplete suffix.

2. The second independent review confirmed both first-round fixes. It identified a mode-switch race and ambiguity between master activation and an older dictation-only save. The desktop now captures the mode on `readback-begin` and validates updates against that choice. Full → Summary and Summary → Full changes apply to the next turn. `activate-voice` distinguishes the disclosed master action from legacy configuration writes. These fixes received regression tests and validation, not a third independent review.

## Focused checks

301 focused tests passed: 137 desktop, 19 server, 39 web unit, 33 Chromium, 72 Rust plus one opt-in audible Rust test. The changed-file `oxfmt --check` and `oxlint --report-unused-disable-directives` passed with explicit paths, and all 62 source, test and protocol files passed the 400-line limit. The desktop bundles built with an unrelated Tailscale dynamic import warning. A browser port collision was resolved by rerunning after the overlapping run ended. These checks cover the installed-voice path, not the blocked features. No workspace-wide checks ran.

Use the following from the repository root. Tests use synthetic data. The last Rust command is intentionally separate because it plays audible speech.

```sh
bun run --cwd apps/desktop vitest run src/voice/ src/backend/backendCleanupChannel.test.ts src/backend/voiceSummary.test.ts
bun run --cwd apps/server vitest run src/voice/
bun run --cwd apps/web vitest run src/components/voice/voiceReadback.test.ts src/components/voice/voiceReadiness.logic.test.ts src/components/voice/VoiceShortcutControl.test.tsx src/routes/-__root.logic.voiceReadback.test.ts src/routes/-__root.delivery-ack.test.ts src/routes/-__root.delivery-routing.test.ts src/routes/-__root.delivery-failure.test.ts src/routes/-__root.orchestration-events.delivery.test.ts
bun run --cwd apps/web test:browser --browser.api.port=63782 src/components/settings/VoiceReadbackSettings.browser.tsx src/components/voice/MessageReadbackControls.browser.tsx src/components/voice/VoiceShortcutControl.browser.tsx src/components/chat/composer/ComposerMicButton.browser.tsx src/components/chat/composer/ComposerPromptEditor.voice.browser.tsx
bun run --cwd packages/contracts typecheck
bun run --cwd apps/desktop typecheck
bun run --cwd apps/web typecheck
NODE_OPTIONS=--max-old-space-size=8192 bun run --cwd apps/server typecheck
bun run --cwd apps/desktop tsdown
cargo fmt -p bigbud-voice --check
cargo clippy --locked -p bigbud-voice --all-targets -- -D warnings
cargo test --locked -p bigbud-voice --all-targets
cargo build --locked --release -p bigbud-voice --bin bigbud-voice
cargo test --locked -p bigbud-voice --lib 'synthesis::platform' -- --ignored
```

## System checks

On this Apple Silicon Mac the desktop `TtsWorker` → release `bigbud-voice --tts` trial returned 49 eligible Apple voices, correctly waited on partial input and reported a completed synthetic sentence at its final UTF-8 byte offset (about 2.2 s including the utterance). In one interruption trial the child exited in about 3 ms after stop and a fresh worker listed voices again. This is not a p95, time-to-first-sound or acoustic-silence measurement. The audible test is opt-in. No live microphone, actual chat, third-party provider or downloaded inference engine was used.

The Windows and Linux speech modules compiled in isolated offline x64 target harnesses. They were not played on those systems. This is not a full cross-platform build: the Windows native recognizer dependency needs the Visual Studio generator. Signed packages, device switching, actual locked/unlocked behavior, hearing quality and resource targets still need hardware verification.

## 19 December 2026 — Readback follow-up and isolated neural trial

Full response now uses a rolling 64 KiB window rather than a total reply limit. Completed long messages are paged from the beginning, checking identity, offsets and the previous prefix. A changed spoken prefix stops playback. Summary still rejects oversized replies and now also checks the selected local model’s context budget. These changes supersede the corresponding limits above, not the platform qualification caveats.

The trial used the [sherpa-onnx 2.0.4](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.4) macOS arm64 shared C API outside the app. The 9,616,335-byte archive matched the published SHA-256 `9a4eed2cc5315d1de1edd5bba8c826605f1c2e319410c50c900f1b5df172751c`. Model, voice, token and English lexicon files were checked against pinned repository object IDs or release digests. Kitten used the separate [English lexicon](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models). No trial artifacts or runtime dependency were retained.

Two CPU threads, speaker 0, speed 1, three synthetic runs each: “The server is ready. All tests passed, and the update is available.” The first sandbox profile aborted before initialization; the successful runs denied network access, user-directory data reads and filesystem writes. Both produced finite, non-silent 24 kHz samples in memory. No playback, saved audio or chat content.

| Model and revision                                                                                                                 | English assets | Reported speakers |    Load | Generation range | Audio duration | Peak RSS |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------: | ----------------: | ------: | ---------------: | -------------: | -------: |
| [Kokoro INT8 v1.0](https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/tree/57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2)    |      148.36 MB |                54 | 0.994 s |    4.468–4.498 s |        5.925 s |   594 MB |
| [Kitten Nano INT8 v0.8](https://huggingface.co/csukuangfj2/kitten-nano-en-v0_8-int8/tree/90dfe12687f7822a90e5afc5931b536ba6caf22a) |       33.95 MB |                 8 | 0.709 s |    1.012–1.035 s |  4.106–4.109 s |   267 MB |

These are full-buffer times, not first-sound measurements. Neither model is qualified for distribution. Pronunciation, cancellation, concurrent dictation, non-English voices, redistribution rights and signed-platform behavior remain unverified. A production catalogue still requires separate distribution and platform qualification.

### Development integration and cleanup

Unpackaged Apple Silicon desktop builds now offer **Settings → Voice → Read replies aloud → Optional neural voice packs**. Kokoro is the recommended trial; Kitten is the smaller alternative. The first download includes the shared runtime. Select **Use**, then a speaker under **Voice**. Downloading alone never changes the voice. Choose a different voice before removing a selected pack. Neither weights nor native inference libraries are bundled.

A second test ran the desktop downloader against the pinned assets in temporary storage, staged the verified files, activated both packs, and checked all 62 speaker entries. The Rust worker’s inference test produced 54,600 samples for Kokoro and 60,000 for Kitten at 24 kHz with the synthetic sentence “The server is ready.” This passed again after adding verification of isolated library copies. Removing Kokoro kept Kitten available; removing Kitten deleted the shared runtime. The trial directory was confirmed empty and removed. This tested synthesis without opening speakers; the audible device path and real chat playback still need manual verification.

## 19 December 2026 — Cross-platform implementation and qualification

The development catalogue and Rust loaders now target macOS arm64/x64, Linux x64 and Windows x64. The desktop checks the pinned model independently of the shared runtime. A separate local worker must successfully load the pinned libraries, validate the API version and resolve its entry points before a pack is offered for playback. Failed probes do not disable system voices or dictation. Release packaging checks the voice executable layout, architecture, expected signatures, model-free TTS handshake and known forbidden asset names. The filename guard cannot identify deliberately renamed payloads.

External discovery checks only explicitly approved local model folders and their Kokoro or Kitten subdirectories. It requires the exact pinned model, voice table, tokens and English lexicon; it never takes libraries from those folders. Runtime-only repair preserves intact model files. Stop retires the worker; desktop-owned staging cleans up after forced termination and conservatively recovers stale worker directories. Application shutdown can interrupt a transfer; the next explicit download can resume a verified staging area.

### Evidence and limits

- Downloaded the three additional upstream 2.0.4 archives into isolated directories, checked release digests and recorded hashes of the required shared libraries. No foreign binaries were executed. Intel macOS library checking passed. Windows and Linux standalone checks covered the loaders, not the entire application: the cross-target recognizer build was blocked in `transcribe-cpp-sys`, and Linux audio development metadata was missing.
- On Apple Silicon, the desktop TTS worker reported completion through the audio device for “Voice test.” (Kokoro, 8.785 s) and “Test complete.” (Kitten, 6.096 s). These durations include setup, generation and playback, not first-sound latency. Stop interrupted another synthetic request and confirmed worker exit in 15.9 ms. A new process listed 49 native voices. No microphone was opened. A later check of the rebuilt helper also resolved the English system default, passed the runtime probe, exposed 62 neural choices and left zero worker staging directories after cancellation during loading.
- The optimized Rust inference check passed using read-only external locations for both packs. With “The server is ready.” and three full-buffer runs per model, real-time factors were 0.711–0.779 (Kokoro) and 0.193–0.201 (Kitten). The first Parakeet preload trial timed out after 30 seconds. A separate retry confirmed the preload event and measured 0.593–0.614 and 0.166–0.171 respectively. Both were faster than real time on this input; the small sample does not establish a performance advantage from preloading or a p95. Temporary models, runtimes, archives and test scripts were removed after the trials.
- Focused coverage includes an actual web-observer to desktop-command path with synthetic provider events, local-only summary registration and cancellation, storage repair, keyboard speaker selection in a 340 px panel, and the four target packaging layouts. No private chat transcript or provider was used.

**Not release-qualified:** signed packages and actual non-host operating systems, microphone-to-speaker interaction, lock and physical route changes, acoustic silence and p95 measurements, network-attempt instrumentation on each native voice family, listening quality and final redistribution clearance. Keep packaged neural playback disabled until the corresponding target has approved runtime provenance, signatures, licences and hardware evidence. Do not relax library validation or substitute a remote engine. No release was published.

## 25 December 2026 — Kokoro full quality and Pocket TTS

Two optional packs were added to the catalogue: Kokoro full quality (54 speakers) and Pocket TTS (Alba and Peter). Release builds on an Apple Silicon Mac, two CPU threads:

| Pack                | Load, managed | Load, another build | Real-time factor | Peak memory |
| ------------------- | ------------: | ------------------: | ---------------: | ----------: |
| Kokoro full quality |         1.1 s |           1.5–1.8 s |        0.38–0.41 |      688 MB |
| Pocket TTS          |     0.8–1.1 s |               1.3 s |        0.18–0.21 |      689 MB |

The Pocket memory figure is from the four-voice test build.

- **Runaway speech:** Pocket often does not stop on short phrases. Each request has a length limit, a result that reaches it is discarded, and up to three seeds are tried. Both voices finished all 32 test inputs; one input needed a second try. Of 19 candidate voices, only these two met the limit of one retry in ten inputs.
- **Model capacity:** the clip, text and output share 1,000 positions, and passing that aborts the process. Text is split or refused before that point. The pinned Linux x64 runtime has the same limit, measured under emulation.
- **User check:** on 25 December the user confirmed that both models work in the development app on macOS.

**Not verified:** Pocket playback on Windows, Linux or Intel Macs. For the Windows and Intel Mac runtimes, only the hashes and exported functions were checked. The splitting of dense phrases is tested, but was added after the last independent review.
