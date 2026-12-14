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
