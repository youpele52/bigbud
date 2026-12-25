# Full-quality Kokoro and Pocket TTS voices

**Date:** 24 December, 2026
**Status:** Implemented on `dev`. The user confirmed both models in the macOS development app on 25 December, 2026. Windows, Linux and Intel Mac playback checks remain; see [Progress](#progress).
**Owner:** planner agent, for bigbud desktop, web and `bigbud-voice`
**Created:** 2026-12-24 23:20 CET (+0100)
**Last modified:** 2026-12-25 CET (+0100)
**Project root:** `/Users/youpele/DevWorld/bigbud`
**Inspected branch and commit:** `dev` at `0b48ae0d80c89b8cedeb947f7c49fce33c723a8b`. See [Plan validity](#plan-validity).

All paths below are relative to the project root. `voice/` means `apps/desktop/src/voice/`, and `synthesis/` means `crates/bigbud-voice/src/synthesis/`.

## Summary

Add two optional downloads to **Settings → Voice → Text to speech models**:

1. **Kokoro full quality** (`kokoro-full`, about 360 MB): the uncompressed version of the Kokoro pack bigbud already offers, with the same 54 speakers.
2. **Pocket TTS** (`pocket`, about 200 MB): a different English model from Kyutai, offered with up to eight fixed voices that pass a reliability check.

Both run on the pinned sherpa-onnx 2.0.4 runtime that bigbud already downloads. Neither is bundled. Kokoro INT8 and Kitten Nano stay the only recommended models.

## Related Work

- bigbud note and Kanban card: None identified. The request came from the bigbud thread "STT Correction (A)".
- [Voice chat and text to speech plan](2026-12-14-bigbud-voice-chat-tts-plan.md): original pack design and security rules.
- [Text to speech report](../reports/2026-12-14-bigbud-voice-chat-tts.md): baseline measurements used below.
- Upstream: [sherpa-onnx v2.0.4 C API](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/sherpa-onnx/c-api/c-api.h), [Pocket implementation](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/sherpa-onnx/csrc/offline-tts-pocket-impl.h), [Pocket C example](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/c-api-examples/pocket-tts-en-c-api.c), [Kyutai Pocket TTS](https://github.com/kyutai-labs/pocket-tts).

## Problem

bigbud offers four neural packs from two families, all English. The user wants better or more varied voices that are free, close to MIT in licence, and need little or no extra setup. Only models the current runtime can load meet the last point.

## Goals

- **G1.** Users can download, use, deselect and remove `kokoro-full` exactly like the existing packs.
- **G2.** Users can do the same with `pocket`, and pick one of its approved fixed voices.
- **G3.** No new runtime, native library or Cargo/npm dependency.
- **G4.** Kokoro INT8 stays the featured recommendation; Kitten Nano stays recommended.
- **G5.** Each pack shows its own licence, and Pocket TTS credits its makers.
- **G6.** The app is honest that Pocket TTS ignores the speaking rate.
- **G7.** Pocket TTS never plays runaway audio, including for very short phrases such as "OK.".
- **G8.** Both models are free, including for commercial use. Kokoro is Apache-2.0. Pocket TTS is CC BY 4.0, which adds one condition: credit.
- **G9.** Files are pinned by revision, size and SHA-256, and discovered across bigbud builds, as today.

## Non-Goals

- Voice cloning, or any way to supply a user's own reference clip.
- Languages other than English, and Kokoro's British dictionary.
- Phonon, Chatterbox, Supertonic or any model that needs another engine.
- Time-stretching Pocket TTS audio to imitate a speaking rate.
- Streaming audio before a phrase has finished generating.
- Changing the recommended models, default voice, or existing pack IDs and files.
- Running on platforms with no pinned runtime (Windows and Linux on ARM).

## Current State

### How a pack works today

| Concern             | Where                                                    | What it does                                                                                       |
| ------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Pack IDs            | `packages/contracts/src/voice.ts:26`                     | `VoicePackId` union; `VoicePack` holds the display fields.                                         |
| Pinned files        | `voice/pack.assets.json`                                 | URL, size and hash per file. Rust embeds the same JSON (`synthesis/pack.rs`, `ASSETS`).            |
| Manifest            | `voice/pack.manifest.ts`                                 | `packFiles` maps IDs to assets.                                                                    |
| Catalog             | `voice/pack.controller.ts:20-25`                         | Name, speaker count and recommended flag. The licence is one hard-coded string in `refresh()`.     |
| Download and verify | `voice/pack.storage.ts`                                  | Hugging Face URLs must pin a 40-character commit. Allows up to 64 files and 1 GB per pack.         |
| Discovery           | `voice/pack.external.ts`                                 | Finds verified packs in user folders and other bigbud builds. Generic over `packFiles`.            |
| Worker environment  | `voice/worker.ts:75-81`                                  | One hand-written `BIGBUD_TTS_EXTERNAL_*` line per pack.                                            |
| Staging cleanup     | `voice/worker.staging.ts:9-19`                           | **Allowlist of filenames.** An unknown filename makes cleanup stop and leave the directory behind. |
| Rust pack files     | `synthesis/pack.model.rs:9-27`                           | Filename lists and the external variable per pack.                                                 |
| Rust engine         | `synthesis/neural.rs`, `synthesis/neural.ffi.rs`         | `Pack` enum, config structs, synthesis from dictionary phonemes.                                   |
| Settings UI         | `apps/web/src/components/settings/VoicePackSettings.tsx` | `sources` record links each pack; the rest is driven by `VoicePack`.                               |

### Facts that shape the work

- **Kokoro full quality is a drop-in.** `voices.bin`, `tokens.txt` and the US English dictionary have the same hashes as the INT8 pack. Only the model file differs, and its name `model.onnx` matches the existing `VARIANT_FILES` list.
- **Pocket TTS takes text, not phonemes.** It has its own tokenizer, so it must bypass `Lexicon`. `pronunciation::expand` still applies, because it returns plain text.
- **Pocket TTS needs a reference clip on every call.** The runtime hashes the clip and caches the computed voice. Only the first 10 seconds are used.
- **Pocket TTS reports one speaker** (`NumSpeakers()` returns 1). The engine's current check that the speaker count equals `pack.speakers()` would reject it.
- **Pocket TTS ignores `speed`.** The v2.0.4 implementation never reads it.
- **Zeroed settings are not all safe.** `num_steps` 0 becomes 5, but `voice_embedding_cache_capacity` 0 means no cache, so the voice would be recomputed for every phrase.
- **Pocket TTS runs away on short phrases.** It decides for itself when to stop, and with very little text it often does not. "OK." produced 40.0 seconds of audio with three of eight voices tested. bigbud sends each sentence alone (`synthesis/text.boundary.rs`), so short phrases are common. Kyutai's own package estimates a length limit from the text; sherpa-onnx uses a fixed 500 frames (40 seconds) unless `max_frames` is passed in `extra`.
- **A runaway passes today's checks.** `Audio::samples` accepts up to 60 seconds, so 40 seconds of noise would be played.
- **Output is 24 kHz**, which `Audio::samples` and `neural.output.rs` already require.
- **The FFI layout already fits.** `Config.pocket` is reserved as `[u64; 8]`, the exact size of the C struct (seven pointers, one `int32_t`, padding).
- **The installed macOS arm64 runtime exports the functions needed:** `SherpaOnnxReadWaveFromBinaryData` and `SherpaOnnxFreeWave`.
- **Measurements.** The plan review ran the pinned files on the pinned runtime, outside the repository, with two threads on an M1 Max. Load times leave out bigbud's own hashing and staging:

  | Model               | Load   | Real-time factor | Peak memory |
  | ------------------- | ------ | ---------------- | ----------- |
  | Kokoro INT8         | 0.56 s | 0.58             | 545 MB      |
  | Kokoro full quality | 0.48 s | 0.37–0.43        | 760 MB      |
  | Pocket TTS          | 0.35 s | 0.16–0.19        | 716 MB      |

### Settled decisions

1. Both models are wanted. Neither replaces an existing pack.
2. IDs are `kokoro-full` and `pocket`. Names are **Kokoro full quality** and **Pocket TTS**.
3. New packs go at the end of the catalog, in that order, with `recommended: false`.
4. Pocket TTS plays at its natural speed. The rate control is disabled with a short explanation while a Pocket voice is selected, and the saved rate is kept for other voices.
5. Pocket voices are chosen by the Phase 2 gate from the candidates listed there. `N` below is the number approved, from 2 to 8. Clips under non-commercial licences (`expresso/`, `ears/`) must not be used.
6. Speakers keep the existing numbered names (`Pocket TTS · 1`).

7. CC BY 4.0 is accepted for Pocket TTS. The user asked for "MIT license or close to it", was told Pocket needs a credit under CC BY 4.0, and then asked for both models.
8. Phrases are not joined to avoid short inputs. Joining would change the spoken offsets that replay and correction depend on. A length limit and retries are used instead.

Decisions 4, 5 and 8 are the planner's defaults, chosen as the smallest honest option. Change them only at the user's request.

### Plan assumptions

| Assumption                                                                      | Evidence                                                                                         | How to verify                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------- |
| Kokoro full quality keeps its speed inside bigbud's worker                      | Measured outside bigbud, above                                                                   | Phase 1 measurement              |
| At least two voices are reliable once the length limit and retries are in place | Voice `alba-mackenna/casual.wav` had no runaway in 29 short inputs; `peter_yearsley.wav` had one | Phase 2 gate                     |
| Approved voices sound good to the user                                          | They are among Kyutai's own default voices                                                       | User listens in the Phase 2 gate |
| Exports exist on the other three targets                                        | Same release and C header; only macOS arm64 was inspected                                        | Platform checks in Phase 4       |

## Phases

### Phase 1: Kokoro full quality

Independently safe to ship. No engine changes.

1. **Assets.** Add a `kokoro-full` array to `voice/pack.assets.json`. The base URL is `https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0/resolve/f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b/`.

   | Saved name    | Remote file         | Bytes     | SHA-256                                                            |
   | ------------- | ------------------- | --------- | ------------------------------------------------------------------ |
   | `model.onnx`  | `model.onnx`        | 325560556 | `b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11` |
   | `voices.bin`  | `voices.bin`        | 28200960  | `1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29` |
   | `tokens.txt`  | `tokens.txt`        | 687       | `6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425` |
   | `lexicon.txt` | `lexicon-us-en.txt` | 5956885   | `7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14` |

2. **Contract and manifest.** Add `"kokoro-full"` to `VoicePackId` and to `packFiles`.
3. **Catalog.** Append the entry to `catalog` in `voice/pack.controller.ts` with 54 speakers. Move the licence into each catalog entry; existing packs keep `Apache-2.0 model`.
4. **Storage guard.** `filesFor` in `voice/pack.storage.ts` rejects the Kitten dictionary for `kokoro`. Apply the same guard to `kokoro-full`.
5. **Worker environment.** Replace the hand-written lines in `voice/worker.ts` with one loop over the external locations. Derive the variable from the ID: upper case, `-` becomes `_`. The four existing names must not change.
6. **Rust.** Add `Pack::KokoroFull` in `synthesis/neural.rs` (name, 54 speakers, `selection`). In `synthesis/neural.ffi.rs`, load `model.onnx` for it and share the Kokoro config arm. In `synthesis/pack.model.rs`, map it to `BIGBUD_TTS_EXTERNAL_KOKORO_FULL` and `VARIANT_FILES`.
7. **UI.** Add `csukuangfj/kokoro-multi-lang-v1_0` to `sources` in `VoicePackSettings.tsx`.
8. **Tests.** Update the affected tests listed under [Testing And Validation](#testing-and-validation), including the mocked pack list in `voice/pack.storage.test.ts`.
9. **Measure.** Extend the ignored `additional_packs_synthesize`-style tests to cover the new pack. Record load time, real-time factor and peak memory next to the INT8 numbers, for a managed pack and for one found in another build.

**Exit criteria:** focused checks pass, and the pack generates speech locally with a real-time factor below 1.0. If it is slower than real time, stop and report.

### Phase 2: Pocket TTS engine (Rust)

Depends on Phase 1 for the per-pack licence and environment loop. Steps 1 to 8 build a local, uncommitted version with all candidate voices. Step 9 is the gate. Only approved voices are kept, and nothing about Pocket TTS is committed before the gate passes.

1. **Assets.** Add a `pocket` array to `voice/pack.assets.json`. Model files come from `https://huggingface.co/csukuangfj2/sherpa-onnx-pocket-tts-int8-2026-01-26/resolve/4145e1e8ec6c81dc73a28641c6ab031ab57ea5b3/`, with the same saved names:

   | File                    | Bytes    | SHA-256                                                            |
   | ----------------------- | -------- | ------------------------------------------------------------------ |
   | `lm_main.int8.onnx`     | 76341079 | `bfc0c7e7e3d72864fa3bb2ee499f62f21ddc1474b885f5f3ca570f8be73e787e` |
   | `lm_flow.int8.onnx`     | 9962530  | `8d627d235c44a597da908e1085ebe241cbbe358964c502c5a5063d18851a5529` |
   | `encoder.onnx`          | 72713165 | `e8f2f6d301ffb96e398b138a7dc6d3038622d236044636b73d920bab85890260` |
   | `decoder.int8.onnx`     | 22693618 | `12b0857402d31aead94df19d6783b4350d1f740e811f3a3202c70ad89ae11eea` |
   | `text_conditioner.onnx` | 16388343 | `0b84e837d7bfaf2c896627b03e3f080320309f37f4fc7df7698c644f7ba5e6b1` |
   | `vocab.json`            | 69478    | `6fb646346cf931016f70c4921aab0900ce7a304b893cb02135c74e294abfea01` |
   | `token_scores.json`     | 123616   | `5be2f278caf9b9800741f0fd82bff677f4943ec764c356f907213434b622d958` |

   Voice clips come from `https://huggingface.co/kyutai/tts-voices/resolve/323332d33f997de8394f24a193e1a76df720e01a/`. These are candidates. After the gate, keep the approved ones in this order and number them from `voice-0.wav`. That order is the speaker index, so never change it after release:

   | Index | Saved name    | Remote file                     | Bytes  | SHA-256                                                            | Licence   |
   | ----- | ------------- | ------------------------------- | ------ | ------------------------------------------------------------------ | --------- |
   | 0     | `voice-0.wav` | `alba-mackenna/casual.wav`      | 958542 | `46264e83cb99115c3d210260e029117566d9c64f20266d10daa78107759ede3e` | CC BY 4.0 |
   | 1     | `voice-1.wav` | `voice-donations/Selfie.wav`    | 480044 | `076968c3122520f3412eb7090e8c1c3f75fe57be1e24a2f96465583d84c71e16` | CC0       |
   | 2     | `voice-2.wav` | `voice-donations/Butter.wav`    | 480044 | `b889e080eec3efa824bddaf875b4f531d75464f88128d08941ae648d9d3ade70` | CC0       |
   | 3     | `voice-3.wav` | `vctk/p228_023_enhanced.wav`    | 804630 | `0a6de25cf12bf1540beb85979f306a92be81fecc051c547c5395e7e5237a3856` | CC BY 4.0 |
   | 4     | `voice-4.wav` | `voice-zero/bill_boerst.wav`    | 955496 | `be4815e4fb760ba1b78117545a260cce4a4c124c7657bc5c6127a0fef8ba661f` | CC0       |
   | 5     | `voice-5.wav` | `voice-zero/caro_davy.wav`      | 743528 | `40c692c005a0268a7a5b6ebae348077d3dca6a86eb6b12bd36e343bbcd71b5f6` | CC0       |
   | 6     | `voice-6.wav` | `voice-zero/peter_yearsley.wav` | 524448 | `fbb3920fda7ae26a5a8b317ffcae1d55c0bd5d89d075205f5a52b1e924b83f51` | CC0       |
   | 7     | `voice-7.wav` | `voice-zero/stuart_bell.wav`    | 745776 | `00c7baeb2fb7a8c1c6198e045b5e853a7ccc04002a51a09b4be3dd7c96994f73` | CC0       |

   All eight were downloaded and checked: mono, 16-bit PCM, 24 to 48 kHz, 5.9 to 12.6 seconds. The runtime resamples them.

   If fewer than four pass, also try these English VCTK clips from the same revision, all CC BY 4.0 and named `vctk/<id>_023_enhanced.wav`: `p229`, `p244`, `p254`, `p259`, `p262`, `p303`, `p315`, `p333`, `p339`, `p360`, `p361`. Pin the size and hash of any that are used.

2. **Pack files.** In `synthesis/pack.model.rs`, add a `POCKET_FILES` list of the seven model files plus the voice clips and map `pocket` to `BIGBUD_TTS_EXTERNAL_POCKET`. Correct the comment that says "only the four" files.
3. **FFI module.** Create `synthesis/neural.pocket.rs`. `neural.ffi.rs` is at 323 lines and must stay within 400. The new module holds:
   - The Pocket config struct: `lm_flow`, `lm_main`, `encoder`, `decoder`, `text_conditioner`, `vocab_json`, `token_scores_json`, then the `i32` cache capacity.
   - Loading of the voice clips. Read the bytes in Rust, then decode them with `SherpaOnnxReadWaveFromBinaryData` and free them with `SherpaOnnxFreeWave`. This avoids passing a file path to a C++ stream, which can fail on Windows with non-ASCII paths. Copy the samples into owned `Vec<f32>`s and reject null, empty or non-positive-rate results.
   - Bind both functions only when loading Pocket, so a problem there cannot affect the other packs.
4. **Layout checks.** Replace `Config.pocket` with the struct, and split `Generation.unused` into `reference_audio`, `reference_audio_len`, `reference_sample_rate`, `reference_text`, `num_steps` and `extra`. The struct sizes (456 and 104) and every existing offset assertion must still hold. Add assertions for `Config.pocket` at 304 and `Generation.reference_audio` at 16. All new fields stay zero for Kokoro and Kitten.
5. **Engine.** Let `Engine` hold either a `Lexicon` or the Pocket voices, instead of always a `Lexicon`. For Pocket:
   - Set the cache capacity to the number of voices.
   - Expect a native speaker count of 1, while `pack.speakers()` stays the number of voices for ID validation.
   - Load everything inside the `with_model` closure, because staged external files are deleted when it returns.
6. **Synthesis.** For Pocket, pass `pronunciation::expand(text)` as text with null phonemes, the clip for the chosen index, `num_steps` 5, and `extra` holding the seed and `max_frames`.
   - **Length limit.** `max_frames = min(500, ceil(12.5 × (2 + characters ÷ 6)))`, counting characters after `expand` and each digit as five, because a digit is spoken as a word. Set `min_char_in_sentence` and `max_char_in_sentence` above any phrase length: the engine otherwise splits at punctuation and applies the limit to each piece alone. One frame is 80 ms, or 1,920 samples. "OK." gets about 2.5 seconds, and 200 characters get about 35 seconds.
   - **Detecting a runaway.** If the result has at least `max_frames × 1920` samples, treat it as a runaway and never play it.
   - **Retry.** Try seeds 42, 43 and 44 in that order. If all three run away, return the normal synthesis error. The app then shows its usual playback error, instead of skipping words silently or playing noise.
   - **Loudness.** Give each approved voice one fixed gain that brings it to the level of `alba-mackenna/casual.wav`, and lower it for a phrase whose peak would pass 0.95. Two candidates measured about 17 dB quieter than that voice.
   - Text with no letters or digits returns `Ok(())` with no audio. This matches the dictionary path; otherwise punctuation alone would fail the phrase.
   - **Text limit.** The model has 1,000 positions, shared by the reference clip, the text's tokens and the generated frames. Passing that aborts the speech process, so refuse the text with the normal synthesis error before calling the engine. After `expand`, count one per UTF-8 byte, plus one per sentence mark (`.`, `!`, `?` and their full-width forms) because the engine adds a space after it. A space before a capital letter other than Q counts zero. Split text that counts more than 460 at spaces, and refuse only a piece that has none. The engine can add three more tokens, so clip, text and 500 frames use at most 976 positions.
   - **Dots inside words.** The engine ends a sentence at every dot, so "2.0.4" would become three. After `expand` and before the limits, say "point" before a digit and "dot" in names such as `README.md`, join initials ("e.g." becomes "e g."), and add the missing space in "done.Next".
   - Reject text containing a NUL byte instead of panicking.
   - Keep the existing limits: 256 input characters, 60 seconds per result, finite and non-silent samples.
7. **Pack enum.** Add `Pack::Pocket` with name `pocket` and one speaker per voice clip.
8. **Set up a local pack.** The app cannot download Pocket TTS until Phase 3. Create a private folder (mode 0700) holding a copy of the verified `runtime` folder and a `pocket` folder (mode 0700) with exactly the pinned files under their saved names. Point `BIGBUD_TTS_PACK_ROOT` at it.
9. **Gate: choose the voices.** Add an ignored test that skips `verify_dictionary` and runs every voice over a fixed set of short inputs, plus three normal sentences. Include at least: "OK.", "No", "Yes.", "Done.", "Fixed.", "Step 1:", "All done.", "e.g.", "v2.0.4", "main", "Why?" and "3.".
   - A voice **passes** if no input fails after its three tries, and at most one input in ten needs a retry.
   - Save short samples of passing voices outside the repository, and ask the user which to keep.
   - Record load time, first and later phrase times, retry counts and peak memory.

**Exit criteria:** the user has approved at least two voices, no test input ends in an error, and phrases after the first have a real-time factor below 1.0, including retries. If not, stop, report the numbers and ask the user how to proceed. Phase 1 is unaffected.

### Phase 3: Pocket TTS in the desktop app and settings

1. **Contract.** Add `"pocket"` to `VoicePackId`. Add two optional `VoicePack` fields: `credit?: string` and `fixedRate?: boolean`.
2. **Manifest and catalog.** Add `pocket` to `packFiles` and append the catalog entry: `N` speakers, `fixedRate: true`, licence `CC BY 4.0 model; voices CC BY 4.0 or CC0`, credit `Pocket TTS by Kyutai, converted to ONNX. Voices from Kyutai’s collection.` Add the name of each approved CC BY 4.0 source, such as Alba MacKenna or the VCTK corpus.
3. **Staging cleanup.** In `voice/worker.staging.ts`, build the model filenames in `payloads` from `packFiles` and keep the four runtime library names explicit. Without this, every use of an external Pocket pack leaves about 200 MB behind.
4. **Settings card.** In `VoicePackSettings.tsx`, add `csukuangfj2/sherpa-onnx-pocket-tts-int8-2026-01-26` to `sources`. When a pack has a credit, show it under the licence as `text-xs` muted text, with a link to `https://github.com/kyutai-labs/pocket-tts`, which holds Kyutai's prohibited-use terms.
5. **Speaking rate.** Work out whether the selected voice belongs to a pack with `fixedRate`, in one shared helper next to `apps/web/src/components/voice/SpeakingRate.tsx`.
   - In `VoiceReadbackSettings.tsx`, disable the slider and show: "Pocket TTS reads at its own speed. Your saved rate applies to other voices."
   - During playback, `apps/web/src/components/chat/composer/ComposerVoiceFrame.tsx` has the readback state. Work out the flag there from `voice` and `packs`, pass it to `ComposerVoicePill.tsx`, and hide `SpeakingRatePopover` (line 197) when it is set.
   - Do not change the saved rate, `readback-rate` handling or phrase timing.
6. **Settings search.** Add a "Pocket TTS" entry beside "Kokoro" and "Kitten" in `SettingsSidebarNav.items.ts`.

**Exit criteria:** download, use, preview, deselect and remove work with mocked commands in browser tests, and the desktop tests pass.

### Phase 4: Real-app checks and documentation

1. Run the manual checks below in `bun run dev:desktop`. The user confirms both packs in the app.
2. After they pass, update the documentation:
   - `README.md` (reply readback section): list the new packs, and correct the outdated statement that packaged builds only use system voices.
   - `docs/CHANGELOG.md`: a short, benefit-first entry under the next release. Do not claim one model sounds better without evidence.
   - `docs/reports/2026-12-14-bigbud-voice-chat-tts.md`: append the new measurements.
   - `docs/plans/README.md`: add a row for this plan.

## Risks And Decision Gates

| Risk                                                                                                                         | Mitigation                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kokoro full quality uses more memory than INT8 (about 760 MB against 545 MB)                                                 | The worker already unloads after 60 seconds idle and never holds two models. Report the figure if bigbud's own measurement passes 1.5 GB.                                                              |
| A pack from another build is copied to staging on every load: about 360 MB for Kokoro full quality, with no free-space check | A failed copy ends with the normal error and is cleaned up. Measure the load time in Phase 1. Report it if it passes three seconds.                                                                    |
| Checking larger packs slows opening Voice settings                                                                           | Managed packs are fully hashed on each refresh, in both TypeScript and Rust. Time it. If the added delay is over one second on the user's Mac, report it; caching managed checks is a separate change. |
| Pocket TTS skips or repeats words                                                                                            | It generates by sampling. Fixed seeds keep results repeatable, and the user listens before voices are approved.                                                                                        |
| Pocket output runs away on a short phrase                                                                                    | Length limit, detection, three seeds and the voice gate in Phase 2. The existing 60-second and 125-second limits do **not** catch this.                                                                |
| A wrong FFI layout could crash the voice process                                                                             | Compile-time size and offset checks, plus the pinned version check. Speech runs in its own process, so the app survives.                                                                               |
| Pocket licence and use terms                                                                                                 | Kyutai's own model page asks people to accept terms before downloading; the pinned ONNX copy does not. The weights are CC BY 4.0. bigbud offers no cloning, credits Kyutai and links to its terms.     |
| The upstream repositories change or disappear                                                                                | Downloads fail with the existing retry message. Installed packs keep working.                                                                                                                          |

**Rollback:** each phase can be reverted alone. An older build ignores the new pack folders. If its saved voice is one of the new ones, it reports the voice as unavailable, and the user picks another. Leftover folders must then be deleted by hand, or removed by a newer build first.

**Must not change:** existing pack IDs, files, hashes and variables; checksum and private-directory rules; external packs staying read-only; the rule that downloading never selects a voice; system speech when neural speech fails to start.

## Testing And Validation

Existing expectations that will change:

| Test                             | Change                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `voice/pack.controller.test.ts`  | Voice total becomes 133 after Phase 1 and 133 + `N` after Phase 3. The last voice becomes `neural:kokoro-full:53`, then the last Pocket voice. The recommended list stays `kokoro`, `kitten`. |
| `voice/desktop.readback.test.ts` | Expected pack ID list.                                                                                                                                                                        |
| `synthesis/neural.rs`            | ID and speaker limits: accept `kokoro-full:53` and the last Pocket voice; reject one past the end of each.                                                                                    |

`voice/pack.storage.test.ts` also needs a change: it replaces `packFiles` with a fixed list of four packs. Add `kokoro-full` in Phase 1 and `pocket` in Phase 3, or both will be "Unknown voice pack".

New tests:

- `voice/worker.staging.test.ts`: a stage holding every Pocket filename is removed; an unknown file is still preserved.
- `voice/worker.staging.test.ts` or the worker tests: all six external variable names are exactly right.
- `voice/pack.storage.test.ts`: `kokoro-full` rejects the Kitten dictionary; every Pocket asset passes the pinned-URL rules.
- `synthesis/pack.model.rs`: every pack's filename list matches its entry in `pack.assets.json`. This catches drift between Rust and TypeScript.
- `synthesis/neural.pocket.rs`: punctuation-only and NUL input, the `max_frames` formula at its limits, runaway detection, and the retry order ending in an error. Test these without loading the model.
- `VoicePackSettings.browser.tsx`: licence, credit and link for Pocket; no credit on other packs.
- `VoiceReadbackSettings.browser.tsx`: rate control disabled for a Pocket voice, enabled for others, saved rate unchanged.
- `apps/web/src/components/chat/view/ChatView.browser/composer.voice.browser.tsx`: the playback rate button is hidden for a Pocket voice and shown for others.

Focused commands. Repository-wide runs need the user's approval first:

```sh
bun run --cwd apps/desktop vitest run src/voice/
bun run --cwd apps/web test:browser src/components/settings/VoicePackSettings.browser.tsx src/components/settings/VoiceReadbackSettings.browser.tsx src/components/chat/view/ChatView.browser/composer.voice.browser.tsx
bun run --cwd packages/contracts typecheck
bun run --cwd apps/desktop typecheck
bun run --cwd apps/web typecheck
cargo fmt --package bigbud-voice --check
cargo clippy --locked --package bigbud-voice --all-targets -- -D warnings
cargo test --locked --package bigbud-voice synthesis
```

Run `oxfmt --check` and `oxlint` with an explicit, non-empty list of changed files, and check that each changed source and test file has 400 lines or fewer.

Local model tests are ignored by default. Set `BIGBUD_TTS_PACK_ROOT` to a private folder with verified packs and the runtime, then run them in release mode with `-- --ignored --nocapture`.

Manual checks on macOS arm64:

1. Download each new pack, cancel once, resume, and select it. Downloading alone must not change the voice.
2. Preview every Pocket voice, and three Kokoro speakers in both versions, with the same sentence.
3. Read a long reply containing code names, paths, numbers, abbreviations and one-word sentences. Stop midway: it must stop at once.
4. Check the rate control with a Pocket voice, then with Kokoro.
5. Remove each pack after choosing another voice. The shared runtime stays while any pack remains.
6. Use a pack found in another bigbud build, then confirm that no `.tts-worker-*` folders remain after the worker stops.

Windows x64, Linux x64 and macOS Intel need the download, preview and removal checks before they are described as tested. Until then, say so in the report.

## Acceptance Criteria

- Six text to speech models are listed, with Kokoro INT8 still featured when no neural voice is selected.
- Both new packs download, verify, speak, deselect and remove on macOS arm64.
- Every offered Pocket voice passed the Phase 2 gate, is approved by the user, and stays the same between phrases.
- No runaway audio is ever played.
- Pocket TTS shows its licence, credit and terms link; other packs show Apache-2.0.
- The rate control is never shown as working for a voice that ignores it.
- No staged model files remain after an external pack is used.
- No new dependency, runtime library or bundled model.
- Focused checks pass, and measurements are recorded.

## Plan Validity

- Based on `dev` at `0b48ae0d80c`. The only uncommitted change is `apps/web/src/components/settings/VoiceSettingsPanel.tsx` (tab icons from this thread), which this plan does not touch.
- External files, hashes and licences were checked on 24 December 2026. Hashes without a large-file record (`tokens.txt`, `vocab.json`, `token_scores.json`) were computed from downloads.
- Recheck this plan if the sherpa-onnx pin moves from 2.0.4, `pack.assets.json` changes shape, or the voice pack code is restructured.

## Handoff Notes

- Order: Phase 1, Phase 2, Phase 3, Phase 4. Do not start the Pocket UI before the engine passes its exit criteria.
- `pack.assets.json` may hold the `pocket` entry during Phase 2 while the TypeScript manifest does not. Users see nothing until Phase 3.
- Settled: both models, IDs, order, the recommended models, the licences, no cloning, and the runtime version. The number of Pocket voices is settled by the Phase 2 gate.
- Ask before every commit and push. Suggested commits: one for Kokoro full quality, one for Pocket TTS.

## Progress

Recorded on 24 December 2026, on an Apple silicon Mac with release builds.

- **Phase 1: complete.** Kokoro full quality loads in 1.1 seconds (1.5 to 1.8 from another build), with a real-time factor of 0.38 to 0.41 and a 688 MB peak.
- **Phase 2: complete.** All 19 candidates were tested. Loading takes 0.8 seconds, the real-time factor is 0.19 to 0.24 including retries, and the peak is 689 MB. Four voices never failed an input, and are kept locally in this order:

  | Index | Remote file                     | Gain | Retries in the 27 original inputs | Licence   |
  | ----- | ------------------------------- | ---- | --------------------------------- | --------- |
  | 0     | `alba-mackenna/casual.wav`      | 1.0  | 0                                 | CC BY 4.0 |
  | 1     | `voice-zero/bill_boerst.wav`    | 3.0  | 5                                 | CC0       |
  | 2     | `voice-zero/peter_yearsley.wav` | 3.0  | 3                                 | CC0       |
  | 3     | `vctk/p333_023_enhanced.wav`    | 1.25 | 4                                 | CC BY 4.0 |

  Five longer inputs ending in short sentences were added later. None needed a retry. After inner dots were spoken as words, the retries became 0, 4, 1 and 4, and "v2.0.4" passed first time in every voice. Voices 0 and 2 now meet the limit of one retry in ten inputs.

  On 25 December, a review found that text with many tokens, such as 256 characters of Chinese, aborted the speech process. The text limit in step 6 now refuses it. For all four voices, the clip measured 13 positions, and text and frames together worked up to 987 and aborted at 988. A second review confirmed the token count, and the limit was then raised from 360 to 460 because long lists of versions were refused. Chinese, Japanese and similar text is refused above about 150 characters.

  The pinned Linux x64 runtime, run under emulation, has the same limit for all four voices. The pinned Windows x64 and macOS Intel runtimes match their hashes and export the functions Pocket needs, but were not run.

- **Voice decision, 25 December 2026:** the user chose Alba (index 0) and Peter (index 1). `N` is 2, and the last Pocket voice is `neural:pocket:1`. The table above is the four-voice test build; only `alba-mackenna/casual.wav` and `voice-zero/peter_yearsley.wav` ship.
- **Phase 3: complete.** Both voices finish all 32 test inputs, and one needs a single retry. The automated checks pass. An independent review found no fault in the app code. Afterwards, splitting of dense phrases was added on its advice; that part is tested but not reviewed.
- **Phase 4: complete on macOS arm64.** The user confirmed that both models work in the app, and the documentation is updated. The other platforms are still unchecked.

## Open Questions

None. The user can ask for more voices or real speed control later.

## Review Record

One independent review round was completed on 24 December 2026, with a `Draft` verdict and nine findings. All nine are addressed in this revision. The most important was the runaway audio on short phrases. This revision has not been independently reviewed again.
