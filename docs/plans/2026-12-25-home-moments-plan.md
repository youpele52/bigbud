# Home moments plan

| Field         | Value                                                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status        | Ready for implementation (Phases 0–3). Phase 4 is blocked only on the Cloudflare dashboard check                                                                                              |
| Created       | 2026-12-25 01:30 CET (+0100)                                                                                                                                                                  |
| Last modified | 2026-12-25 04:10 CET (+0100)                                                                                                                                                                  |
| Project root  | `/Users/youpele/DevWorld/bigbud`                                                                                                                                                              |
| Branch / SHA  | `dev` @ `756611f55329bc444bb230d4531f08e46c303426`                                                                                                                                            |
| Worktree      | Uncommitted paths from other threads; one overlaps: `apps/web/src/components/settings/SettingsSidebarNav.items.ts` (step 13), so coordinate with that thread and stage only this plan's hunks |
| Related       | Reference recording: Antigravity holiday composer (snow, hat, "on us" banner)                                                                                                                 |

## 1. Goal and definition of done

Turn the new-chat empty state (logo + "What's on your mind, <name>?") into a **home surface** that
shows intentional, lightweight **moments**: a message, an optional call to action (CTA), and an
optional built-in visual effect/ornament. Moments are not holiday-only: releases, milestones, gifts
("limits reset, on us"), notices and seasonal touches all use the same system.

Moments come from three sources: (1) **built-in** moments shipped with the app build, (2) a static **remote feed** published with the marketing site on Cloudflare Pages, (3) **local**,
on-device triggers. The same schema and CSS presets serve desktop, mobile web, the marketing site
and (later) a native mobile app.

### Acceptance criteria

1. **Where:** a moment renders on the desktop main new-chat empty state and on the mobile-web empty
   thread, inside the shared `ChatGreetingSurface`, with no layout shift of the greeting or composer.
   It renders only when the existing greeting eligibility holds: desktop when `useChatGreeting` returns a
   greeting (`greeting != null`); mobile when `useMobileGreeting` returns a greeting in
   `MobileThread.view.tsx` (empty state shown, no older history, recovery freshness `current`, settings
   loaded, identity known). Threads with history that are still loading never flash a moment. The side
   chat and the no-active-thread screen (`ChatViewEmptyState`, `ChatView.tsx:43–44`) never show moments.
2. **Many at once, random pick:** any number of moments can be live (feed cap 50). Each time the home
   view becomes eligible, one is picked at random (weighted) from the eligible pool. Publishing adds
   to the pool and never replaces older moments. The same moment is not shown twice in a row when
   another is available.
3. **Removed means gone:** a moment that is no longer in the latest feed is never shown, including
   one currently on screen (hidden at once). Built-in moments can be withdrawn by listing their id in
   the feed's `retiredIds`.
4. **Light:** effects are CSS-only, except an optional lazily loaded canvas preset capped at 80
   particles. Animation pauses when the document is hidden or the surface unmounts; the effect fades
   when the user starts typing. _Implementation note (2026-12-25):_ the canvas preset is deferred
   because every v1 preset is pure CSS; `./canvas` is not shipped in v1 and is added only with the
   first preset that needs it.
5. **Reduced motion:** `prefers-reduced-motion: reduce` renders a still variant of the same design.
6. **Setting:** an Appearance setting "Moments" with `On` / `Still only` / `Off`. It is a **server
   setting** (`ServerSettings.moments`, the same path as `greetingName`), edited from desktop
   Appearance and followed by desktop and every mobile-web client of that server. `Off` renders
   nothing anywhere and stops the server's feed fetching. Moments are not dismissible (amendment 2026-12-25): a moment ends with its window or the Moments setting.
7. **Validation (no signing in v1):** the server and the marketing build fetch/read the feed over
   HTTPS and validate it strictly (schema, size, limits, link allowlist). Invalid, oversized, older or
   unknown-`schemaVersion` feeds are ignored; built-in and local moments keep working. Browsers never
   fetch the feed.
8. **Forward compatibility:** unknown effect/ornament presets degrade to message-only; unknown or
   platform-unsupported CTA actions hide the CTA.
9. **CTAs:** allowlisted actions only (matrix in section 6). URLs must be `https` on `bigbud.app`,
   `www.bigbud.app`, or `github.com` under `/youpele52/bigbud`.
10. **Rust tool:** `bigbud-moments` validates content, builds the feed into
    `apps/marketing/public/moments/v1/feed.json`, and generates the built-in moments file. An empty
    feed is the kill switch.
11. **Mobile web** receives moments only from the desktop/remote bigbud server it is connected to.
12. **Marketing** renders the current feed's `marketing`-audience moments with the same presets.
13. A documented **content-only publishing path** exists (Phase 4).

## 2. Background and evidence

Settled with the user (2026-12-25):

- Mostly/only CSS; small canvas only if needed; respect `prefers-reduced-motion`.
- Intentional, not holiday-only; the empty state is "the homepage, like google.com".
- Content delivered between releases from a Rust-built backend artifact; serves desktop, mobile web,
  future mobile app and marketing.
- **Data, not code:** the feed references built-in presets; never remote HTML/CSS/JS.
- **Static feed** (unsigned in v1, decided 2026-12-25) in the marketing site `public/` on Cloudflare Pages (Option A); frequent
  marketing redeploys are fine; no VPS at any stage.
- **CTAs allowed**; URL hosts `bigbud.app`, `www.bigbud.app`, `github.com/youpele52/bigbud/**`.
- **Mobile web follows its desktop/remote server**; the Moments setting is a server setting;
  the last-shown history is per client; the server does not fetch while the setting is `off`.
- **Content-only publishing path** to `marketing`.
- **Many moments live, random pick, additive publishing.**
- **No caching:** the latest feed is the whole truth; nothing persisted; no ETag; no `_headers` rule.

## 3. Plan assumptions

| Assumption                                                            | Evidence                                                                                                                                                  | How to verify                                                                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Marketing deploys via Cloudflare Pages git integration on `marketing` | No deploy step in `.github/workflows/*`; Pages advanced-mode worker in `apps/marketing/worker/index.ts`; `origin/marketing` exists                        | User checks the dashboard (blocker, Phase 4 only)                                   |
| The Pages build has the whole repo and can resolve workspace packages | `apps/marketing` `prebuild` already runs `bun ../../scripts/fetch-download-stats.ts`, so the repo root is present; workspace install is not yet confirmed | Same dashboard check: root directory and install command; Phase 4 dry run (step 22) |
| Pages builds need no Rust                                             | Feed and built-in file are generated locally/CI and committed                                                                                             | Step 22 dry run without cargo                                                       |
| The desktop/remote server can fetch `https://bigbud.app/...`          | Server already does outbound HTTPS (release/remote-agent downloads)                                                                                       | Failure is non-fatal by design                                                      |
| Server settings reach mobile web unredacted                           | `apps/server/src/ws/wsStreams.ts` limited authority strips only keybindings; `MobileThread.tsx:312` reads `serverConfig.settings.greetingName`            | Step 17 test                                                                        |

## 4. Scope

**In scope:** schema (Rust + TS), Rust validate/build/bundle CLI, static feed, server
pool resolution (built-in + remote − retired) and relay to web and mobile web, CSS preset library,
optional canvas preset, shared banner, Appearance setting, web-only local triggers,
marketing rendering, publishing runbook, one real first moment.

**Out of scope:** native app rendering (schema allows it), Rust Cloudflare Worker / admin UI /
scheduling, analytics, per-user targeting, remote HTML/JS, local triggers on mobile web, moments on
`ChatViewEmptyState` and the side chat, the `composer` ornament anchor, any caching of the feed.

**Must remain unchanged:** greeting text selection and shimmer, composer behavior and layout,
Seasonal icon (`packages/shared/src/appIcon.ts`), What's New flow, marketing `/download/*` worker
routes, release-signing keys and rotation.

## 5. Repository findings

| Area                 | Files (line counts at `756611f`)                                                                                                                                                                                                                                                     | Notes                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Empty-state host     | `packages/ui/src/chatGreetingSurface.tsx` (42), `apps/web/src/components/chat/common/ChatGreeting.tsx` (7), `MessagesTimeline.tsx` (396; renders `ChatGreeting` at :311–312 whenever `rows.length === 0 && !isWorking`), `apps/mobile-web/.../MobileMessages.tsx` (`showEmptyState`) | Surface: "eligibility and greeting selection stay with each host"                            |
| Greeting eligibility | `apps/web/src/components/chat/common/ChatGreeting.logic.ts` (`canShowChatGreeting`), `ChatGreeting.hooks.ts` (`useChatGreeting` → greeting non-null only when eligible), called from `chat-view/chat-view-timeline.hooks.ts:295`                                                     | Gate moments on `greeting != null`                                                           |
| Thread id            | `apps/web/src/hooks/useActiveThreadIdFromRoute.ts`; composer store keyed by thread (`apps/web/src/stores/composer/types.store.ts:292` `setPrompt(threadId, prompt)`)                                                                                                                 | Moments hook reads the route thread id; no prop drilling                                     |
| Side chat            | `apps/web/src/components/chat/side-chat/FloatingSideChat.tsx` (302) renders `MessagesTimeline`                                                                                                                                                                                       | Provides the suppression context                                                             |
| Do-not-touch files   | `MessagesTimeline.tsx` (396), `ChatViewChatBody.tsx` (399), `apps/mobile-web/src/lib/mobileRpc.ts` (396), `packages/contracts/src/server/rpc.ts` (400, split first)                                                                                                                  | 400-line limit                                                                               |
| Reduced motion       | `apps/web/src/hooks/usePrefersReducedMotion.ts`, `ChatGreeting.shimmer.css:35`                                                                                                                                                                                                       | CSS `@media (prefers-reduced-motion: reduce)` in presets                                     |
| Settings             | `packages/contracts/src/core/settings.ts` (395, `ServerSettings` with `greetingName`), `settings.serverPatch.ts` (259), `settings.greeting.ts`, `apps/web/src/components/settings/GreetingNameInput.tsx`, `AppearanceSettingsPanel.tsx` (282), `SettingsSidebarNav.items.ts`         | Follow `greetingName` end to end                                                             |
| Streaming RPC        | `packages/contracts/src/server/rpc.sshConnectionState.ts`, `apps/server/src/ws/wsRpcHandlers.sshConnectionState.ts`, `apps/web/src/rpc/wsRpcClient.sshOwnerAdmission.ts`                                                                                                             | Pattern for `WsSubscribeMomentsRpc`                                                          |
| Mobile RPC           | `packages/contracts/src/server/rpc.mobile.ts` (35, `MobileWsRpcGroup`), `apps/server/src/ws/ws.mobile.ts` (353), `apps/mobile-web/src/hooks/useMobileServerConfig.ts`                                                                                                                | New client file `mobileRpc.moments.ts`                                                       |
| Server conventions   | `apps/server/src/mobile/{Services,Layers}`, `apps/server/src/server.ts` (398; `ServerSettingsLive` at ~232), `server.coreLayers.ts` (layer-split precedent), dev signal `devUrl` in `apps/server/src/cli/cli.config.ts:48`                                                           | `moments/Services` + `moments/Layers`; register in `server.coreLayers.ts`                    |
| Marketing            | `apps/marketing/package.json` (deps: `astro` only; `prebuild`, `build` bundles worker), `public/data/downloads.json`, `public/_routes.json` (`/download/*` only)                                                                                                                     | Feed is a static asset; worker untouched                                                     |
| Rust workspace       | `Cargo.toml`, `crates/AGENTS.md` (new-crate and dependency rules; lints deny unwrap/expect/indexing), `rust-toolchain.toml` (1.95.0, no wasm target), `Cargo.lock` (has `clap`, `toml`, `semver`, `base64`; no `ed25519-dalek`, no `time`/`chrono`/`jiff`)                           | `bigbud-moments` is a real boundary: standalone binary + library reusable by a future Worker |
| Commands             | `docs/COMMANDS.md`, root `justfile`                                                                                                                                                                                                                                                  | Add new commands to both                                                                     |

## 6. Schema, pool and pick (contract)

Rust serde types in `crates/bigbud-moments` are the source of truth, mirrored by Effect Schema in
`packages/contracts/src/moments/` (subpath export). Shared fixtures in
`crates/bigbud-moments/fixtures/` (valid and invalid) are decoded by Rust tests and a contracts
Vitest test.

```text
Feed      { schemaVersion: 1, generatedAt, moments: Moment[], retiredIds: string[] }
          // ≤ 64 KiB, ≤ 50 moments, ≤ 200 retiredIds; retiredIds never overlap moment ids
          // unknown top-level fields are ignored, so a later `signature` field stays backward compatible
Moment    { id (kebab, ≤64), weight? (int 1–10, default 1), slot: "home",
            window: { from, to?, timezone: "local" | "utc" },
            audience?: { channels?, platforms?: ("desktop"|"mobileWeb"|"marketing"|"mobileApp")[],
                         minVersion?, maxVersion?, locales?, hemisphere?: "north"|"south" },
            message: { title (≤80), body? (≤240) },          // plain text only
            cta?: { label (≤32), action: CtaAction },
            effect?: { preset: EffectPreset, intensity: "low"|"medium", palette?: hex[] (≤4) },
            ornament?: { preset: OrnamentPreset, anchor: "logo" } }
CtaAction      = whatsNew | settings{route} | prefill{text ≤500} | url{href}
EffectPreset   (v1) = snow | confetti-burst | glow | shimmer | sparkle
OrnamentPreset (v1) = santa-hat | party-hat | sparkle-badge
```

- **No signing in v1** (user decision 2026-12-25): HTTPS plus strict validation, plain-text messages,
  the link allowlist and the size cap bound what a hosting or branch takeover could do. Signing can be
  added later as an extra top-level field without breaking older apps.
- **Times:** `timezone: "utc"` → RFC 3339 with `Z` (e.g. `2027-01-01T00:00:00Z`); `timezone: "local"`
  → floating `YYYY-MM-DDTHH:MM:SS` with no offset, compared against the viewer's local clock.
  `generatedAt` is always UTC RFC 3339. Fixtures cover both forms.
- **Ordering:** the server accepts a feed only if `generatedAt` is newer than the one it holds (equal
  = silent no-op, older = rejected). There is no feed expiry and no re-publish schedule.
- **Built-in moments must have `window.to`** (validator enforces), so a withdrawn built-in moment
  always ends on its own even when the server is offline (see section 9).
- **CTA matrix (v1):**

  | Action     | Desktop web                                                     | Mobile web         | Marketing   |
  | ---------- | --------------------------------------------------------------- | ------------------ | ----------- |
  | `whatsNew` | Opens What's New                                                | Hidden             | Hidden      |
  | `settings` | Navigates to route                                              | Hidden             | Hidden      |
  | `prefill`  | Shown only while the route thread's draft is empty; `setPrompt` | Hidden             | Hidden      |
  | `url`      | Opens with the app's external-link opener                       | Opens in a new tab | Normal link |

  URL rule: `https`, host exactly `bigbud.app`/`www.bigbud.app`, or `github.com` with a path under
  `/youpele52/bigbud`. The allowlist is a constant in `@bigbud/shared/moments/cta` and in the Rust
  validator, checked against the same fixtures; changing it needs an app release.

`faded` (user typing) fades only the effect and ornament; the banner and its CTA stay usable.

**Pool resolution (server):** pool = built-in moments (generated file, step 11) minus `retiredIds` of
the current feed, plus the current feed's moments; a feed moment replaces a built-in one with the same
id. A new feed replaces the remote part wholesale (never merged), so a removed moment is gone. No
feed (offline start, fetching off, expired) means built-in moments only. Nothing is persisted.

**Client filter:** pool + web-only local moments → keep those whose window contains now, whose
audience matches (platform, channel, version via `semver`-compatible comparison, locale, hemisphere
inferred from the IANA timezone)) → the eligible pool.

**Pick:** when the home view becomes eligible (criterion 1), pick one moment at random, weighted by
`weight`, excluding the last-shown id when more than one is eligible; then record it as last shown.
The pick is stable while the view stays mounted and eligible; a pool update that removes the shown
moment hides it immediately with no replacement until the next mount. Randomness is injected
(`random: () => number`). The Rust side implements the filter (for validation and `preview`), not the
pick; `preview` prints each eligible moment's probability.

## 7. Implementation steps

### Phase 0: Prerequisites

1. Split `packages/contracts/src/server/rpc.ts` (400 lines) by concern so adding an RPC keeps every
   file ≤ 400 lines. Behavior-neutral; contracts typecheck and existing tests.
2. Rust dependencies (approved by the user 2026-12-25; with signing dropped only `time` is needed):
   `time` (features `parsing`, `formatting`, `macros`; no default features). Reuse existing `clap`,
   `toml`, `semver`, `serde`, `serde_json`. `ed25519-dalek`, `rand_core` and `getrandom` are **not**
   added. CLI-only dependencies (`clap`, `toml`) are optional behind a `cli` feature and the binary has
   `required-features = ["cli"]`, so `cargo build --locked -p bigbud-moments --lib --target
wasm32-unknown-unknown` compiles only browser/Worker-safe code. Record the `time` review (license,
   maintenance, transitive cost, wasm support) in the crate README or module docs. Document `rustup
target add wasm32-unknown-unknown` in `docs/COMMANDS.md` (the toolchain file is not changed).
3. (Removed 2026-12-25: no signing key in v1.)

### Phase 1: Contract, shared logic, Rust CLI

4. `crates/bigbud-moments` (add to root `Cargo.toml` members). Library (`no tokio`, no filesystem,
   builds for `wasm32-unknown-unknown`): `model.rs` (unknown object fields ignored; preset/CTA enums
   carry `#[serde(other)] Unknown`), `validate.rs` (section 6 limits, URL allowlist, `retiredIds`
   disjoint from moment ids, built-in moments require `window.to`, `from < to`), `filter.rs`,
   `time.rs` (fixed-format parsing). `main.rs` only composes the CLI. Subcommands:
   - `validate` (both `content/moments/remote/` and `content/moments/bundled/`),
   - `build --out apps/marketing/public/moments/v1/feed.json` (reads only `remote/`; warns about and
     leaves out moments whose window already ended; `--empty` for the kill switch),
   - `bundle --out packages/shared/src/moments/bundled.generated.json` (reads only `bundled/`;
     it ships inside the app; also drops ended windows),
   - `preview --at <RFC 3339> --platform <p>`.
     Content: one TOML file per moment.

5. `packages/contracts/src/moments/` (schema, subpath export) and `core/settings.moments.ts`
   (`MomentsMode = "on" | "still" | "off"`, default `"on"`). Add `moments` to `ServerSettings` in
   `core/settings.ts` with one import line (must stay ≤ 400; if not, move a neighbouring group to its
   own `settings.*.ts` first) and to `settings.serverPatch.ts`, mirroring `greetingName`.
6. `packages/shared/src/moments/` with separate subpath exports:
   - `filter.ts`, `pick.ts`, `cta.ts` (allowlist + CTA matrix), `local.ts` (local triggers),
     `history.ts` (last-shown id only; storage adapter injected; no dismissals),
     `bundled.generated.json` (output of step 4 `bundle`, committed) — all browser-safe;
     - `validate.ts` (browser-safe TS mirror of the Rust validator: schema decode via contracts, size and
       count limits, link allowlist, `retiredIds` disjointness) used by the server and the marketing
       build.
7. Fixture parity tests (Rust and Vitest) over `crates/bigbud-moments/fixtures/`: every valid fixture
   passes and every invalid fixture fails in both validators, and a feed built by the Rust CLI
   validates in TS.

### Phase 2: Rendering with built-in moments (server relay, no remote feed yet)

8. New package `packages/moments-ui` (`@bigbud/moments-ui`, explicit subpath exports; separate from
   `@bigbud/ui` because marketing needs framework-free CSS and DOM output without its React and
   lucide dependencies):
   `./presets.css` and `./presets/<name>.css` (framework-free; each has a reduced-motion still variant
   and pauses via `data-moment-paused`), `./canvas` (`mountCanvasPreset()`, lazy, ≤ 80 particles,
   stops when paused/hidden; _deferred, not shipped in v1: every v1 preset is pure CSS_), `./react` (`MomentLayer` for effect/ornament and `MomentBanner` for
   title/body/CTA, no dismiss button; unstyled structure with class hooks, action button rendered through a
   `renderAction` prop so web can pass its shadcn `Button` and mobile its own), `./dom`
   (`renderMomentMarkup()` for Astro). React is a peer dependency; marketing never imports `./react`.
9. Extend `ChatGreetingSurface` with optional `moment` (ReactNode) and `faded` (boolean) props,
   rendered in an absolutely positioned layer so greeting and composer never shift. No selection
   logic in the surface.
10. Server pool and RPC: `apps/server/src/moments/Services/MomentsPool.ts` and
    `Layers/MomentsPool.ts` (`MomentsPoolLive`, depends on `ServerSettingsService` and `ServerConfig`) resolve the pool from
    `bundled.generated.json` (remote part empty in this phase). Compose the moments layers in a new
    `apps/server/src/server.momentsLayers.ts` and provide it into `RuntimeDependenciesLive` in
    `apps/server/src/server.ts` above `Layer.provideMerge(ServerSettingsLive)` (line ~232). `server.ts`
    is 398 lines: one import plus one provide line at most; if that would exceed 400, first move an
    existing layer group into its own `server.*Layers.ts` (as `server.coreLayers.ts` does). Add the
    moments services (or test layers) to `apps/server/src/server.test.app.ts` and the mobile test app
    so existing WebSocket tests keep building, and expose the pool to the desktop and mobile WebSocket
    handlers the way existing handlers read services.
    `packages/contracts/src/server/rpc.moments.ts`: `WsSubscribeMomentsRpc` (`stream: true`, payload
    `{}`; emits `{ moments: Moment[] }`, the resolved pool, first the current value and then each
    change; emits an empty list while `ServerSettings.moments` is `off`). Handler
    `apps/server/src/ws/wsRpcHandlers.moments.ts`; web client wiring like
    `wsRpcClient.sshOwnerAdmission.ts`.
11. Web host `apps/web/src/components/moments/`: `useActiveMoment()` (subscribes unless the setting is
    `off`; merges local moments from `@bigbud/shared/moments/local`; filters; picks only when
    eligible), the CTA dispatcher per the matrix (What's New store
    `apps/web/src/stores/ui/whatsNew.store.ts`, router navigation, `setPrompt(threadId, text)` with
    `threadId` from `useActiveThreadIdFromRoute()`, external-link opener). Wire into `ChatGreeting.tsx`:
    render the moment only when `greeting != null` (`ChatViewEmptyState` passes no greeting, so the
    no-active-thread screen is excluded). Suppression: `MomentsSuppressedContext` (default
    `false`) provided as `true` in `FloatingSideChat.tsx`; the `!= null` gate above covers `ChatViewEmptyState`. Fade:
    read the route thread's draft from the composer store; `faded` = draft non-empty. Pause on
    `visibilitychange`. `Still only` renders the still variant regardless of OS motion settings.
    `MessagesTimeline.tsx`, `ChatViewChatBody.tsx` and `chat-view-timeline.hooks.ts` are not modified.
12. Local triggers (web only, v1): first eligible new chat after an app update (CTA `whatsNew`) and
    hemisphere-aware season start (hemisphere from the IANA timezone; unknown → none).
13. Setting UI: a row in `AppearanceSettingsPanel.tsx` next to "Seasonal icon", saving through the
    server-settings path used by `GreetingNameInput.tsx`; search entry in `SettingsSidebarNav.items.ts`.
14. Mobile web: add `WsSubscribeMomentsRpc` to `MobileWsRpcGroup` (`rpc.mobile.ts`) and its handler
    wiring in `ws.mobile.ts`; client code in new `apps/mobile-web/src/lib/mobileRpc.moments.ts`;
    `useMobileMoments()` subscribes unless `serverConfig.settings.moments === "off"`; last-shown history in
    `localStorage` keyed by server host; pick only when `useMobileGreeting` returns a greeting in
    `MobileThread.view.tsx` (119 lines; it already combines empty state, `!hasOlderHistory`, freshness
    `current`, settings and identity), then pass `moment`/`faded` through `MobileMessages.tsx` to
    `ChatGreetingSurface`. `faded` = `composerState.prompt` non-empty (`MobileThread.state.ts:33`),
    passed from `MobileThread.tsx` (389 lines; keep it to one prop) via `MobileThreadView`.
    Mobile renders `MomentBanner` with only the `url` CTA (matrix).
15. First real moment (e.g. New Year 2027) as built-in content, with `window.to`.

### Phase 3: Remote feed

16. `apps/server/src/moments/Services/MomentsFeed.ts` + `Layers/MomentsFeed.ts` (`MomentsFeedLive`):
    fetch `https://bigbud.app/moments/v1/feed.json` at startup and hourly (±5 min jitter); 10 s
    timeout; reject bodies over 64 KiB; validate with `@bigbud/shared/moments/validate`; apply the
    `generatedAt` ordering rule (section 6); hold the latest feed in memory only and hand it to
    `MomentsPoolLive`, which re-emits the resolved pool. Skip fetching while `ServerSettings.moments`
    is `off` (drop the held feed; fetch immediately when it turns back on) or when the new operator
    override `BIGBUD_MOMENTS_FEED=off` is set. `BIGBUD_MOMENTS_FEED_URL` (test feeds) is honoured only
    when the server runs with `devUrl` set (`cli.config.ts`); tests inject the fetch function as a layer parameter. The server setting is authoritative for fetching; clients also gate
    rendering on it. Failures log at debug level and never reach users.
17. Remote backends run the same layers; without internet they serve built-in moments only.

### Phase 4: Marketing and content-only publishing

18. `apps/marketing/package.json`: add `@bigbud/moments-ui` and `@bigbud/shared` as workspace
    dependencies.
19. Astro: read the committed `public/moments/v1/feed.json` at build time, validate it with
    `@bigbud/shared/moments/validate` (the build fails on an invalid feed), and render the
    `marketing`-audience moments with `@bigbud/moments-ui/dom` + `presets.css` on the home page. No
    `_headers` cache rule.
20. Runbook `docs/operations/moments-publishing.md` and commands in `docs/COMMANDS.md` + `justfile`:
    `moments-validate`, `moments-build`, `moments-bundle`, `moments-preview`. Content-only
    path: a commit touching only `content/moments/remote/**` and `apps/marketing/public/moments/**` may
    go straight to `marketing` with the user's explicit approval, then is cherry-picked to `dev` and
    `main` in the same session. Anything else goes through the normal release sync. Kill switch:
    `moments-build --empty`, then publish via the content-only path.
21. Optional CI guard on `marketing` pushes: `bigbud-moments validate` and a
    path check for content-only commits.
22. Dry run before the first publish: a clean checkout runs the Pages install and build commands
    confirmed in the blocker check, with no cargo, and produces `dist/moments/v1/feed.json` and the
    rendered moment.

## 8. Validation plan

- **Rust (scoped):** `cargo fmt -p bigbud-moments --check`,
  `cargo clippy --locked -p bigbud-moments --all-targets --all-features -- -D warnings`, `cargo test --locked -p bigbud-moments --all-features`,
  `cargo build --locked -p bigbud-moments --lib --target wasm32-unknown-unknown`. Tests: limits,
  URL allowlist, `retiredIds` overlap rejected, built-in without `window.to` rejected, ended windows
  dropped by `build`/`bundle`, fixture decoding, `time.rs` parsing of both formats.
- **Shared/contracts (Vitest, focused):** filter (windows, floating local vs UTC, open-ended remote
  windows, audience, hemisphere), pick (seeded weights, no immediate repeat, single-item pool), CTA
  matrix and allowlist, last-shown history, validate (good, oversize, too many moments, bad link host, overlapping
  `retiredIds`, unknown `schemaVersion`, unknown top-level field ignored), Rust-built feed validated in TS.
- **Server (Vitest, focused):** pool = built-in − retired + feed; feed replaces remote part (removed id
  disappears for subscribers); older or equal `generatedAt` ignored; timeout/oversize/invalid feed keep the
  held feed; offline start → built-in only; setting `off` → empty stream and no fetch; turning it back
  on fetches immediately; `BIGBUD_MOMENTS_FEED=off`; URL override ignored without `devUrl`; mobile
  group admits the method.
- **Web browser tests** (`bun run --cwd apps/web test:browser <file>`): no moment on a hydrating thread
  with history; no moment on the no-active-thread screen; prefill hidden when a draft exists; no moment in the side chat; still variant under reduced motion and under `Still only`;
  pause on hidden; fade on typing; no greeting/composer layout shift (bounding boxes); no dismiss button; a pool update removing the shown moment hides it; CTA per matrix.
- **Mobile web:** focused tests for `useMobileMoments` (off → no subscription, last-shown history keyed by
  host, only `url` CTA, no moment with older history loading or stale recovery freshness, fade from
  `composerState.prompt`).
- **Marketing:** `bun run --cwd apps/marketing test`; build fails on an invalid feed; step 22 dry
  run.
- **Repo rules:** typecheck affected packages; focused `oxfmt`/`oxlint` on changed paths (never an
  empty file list); 400-line check on changed files; workspace-wide checks only with approval; never
  `bun test`.
- **Manual:** desktop dev with `BIGBUD_MOMENTS_FEED_URL` pointing at a local test feed; mobile web
  connected to desktop; macOS reduced motion on; CPU flat while the window is hidden.

## 9. Risks and rollout

| Risk                                            | Mitigation                                                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting or branch takeover shows arbitrary text | No signing in v1 (user decision): plain text only, link allowlist, size cap, strict validation, kill switch; signing can be added later as a backward-compatible field |
| Withdrawn built-in moment while server offline  | Known limitation of no caching: `retiredIds` applies only while a feed is held. Bounded by the mandatory `window.to` on built-in moments                               |
| Distracting or heavy animation                  | Fixed presets, intensity cap, particle budget, pause when hidden, fade on typing, `Still only`/`Off`                                                                   |
| Bad publish                                     | Astro build fails on an invalid feed; `generatedAt` rule; kill switch                                                                                                  |
| Schema drift TS ↔ Rust                          | Shared fixtures in both languages; `schemaVersion` gate                                                                                                                |
| Branch drift from content-only commits          | Path-restricted commits, same-session cherry-pick to `dev`/`main`, optional CI guard                                                                                   |
| Privacy                                         | Feed fetch carries no identifiers; targeting evaluated on device                                                                                                       |

Rollout: Phase 2 ships built-in moments with the setting on by default; Phase 3 turns on the remote
feed; Phase 4 publishes. Rollback: empty feed, `BIGBUD_MOMENTS_FEED=off`, the user setting,
or a build without the slot.

## 10. Plan validity

Valid for `dev` @ `756611f55329`. Revalidate if `ChatGreetingSurface`, `useChatGreeting` /
`canShowChatGreeting`, or the `MessagesTimeline` empty-state branch change; `rpc.ts`, `rpc.mobile.ts`,
`core/settings.ts` or `settings.serverPatch.ts` are restructured; marketing hosting or its production
branch/build settings change.

## 11. Handoff notes

- Order: Phase 0 → 1 → 2 (ship) → 3 → 4. Each phase ships on its own.
- Settled, do not reopen without new evidence: everything in section 2, plus the decisions recorded
  below.
- Implementer chooses only preset visuals and copy.

### Independent review record

- Round 1 (requested 1, completed 1): 11 findings; #2–#9 fixed, #1 and #10 resolved by user
  decisions, #11 (`_headers`) later dropped by the user (no caching).
- Round 2 (user-requested): 13 findings, all addressed in this revision: greeting-eligibility gate
  (#1), server-resolved pool for web and mobile web (#2), shared banner and CTA matrix (#3), thread id
  from the route (#4), full Rust dependency list and base64 signature over exact feed bytes (#5),
  offline `retiredIds` limitation recorded (#6), Pages build check extended (#7), stale wording (#8),
  `devUrl`-gated URL override (#9), `Services`/`Layers` layout and `server.coreLayers.ts` (#10),
  Node-only `verify` subpath and criterion 7 wording (#11), missing behaviours and tests (#12), stale
  worktree claims (#13). #2, #3 and #6 rest on Q1–Q3, since confirmed.
- Round 3 (final): Phases 0–3 judged Ready once Q1–Q4 are confirmed, after 4 corrections, all
  applied: mobile gate on `useMobileGreeting`, desktop gate `greeting != null` (no-active-thread
  screen), moments layers in `server.momentsLayers.ts` provided in `server.ts` plus test-app wiring,
  CLI dependencies behind a `cli` feature for the wasm library build; worktree overlap noted; Low items
  (time formats, mobile fade source, prefill-on-empty-draft, `faded` scope, package rationale) applied.
  These round-3 corrections were not re-reviewed.

### Amendment (2026-12-25, after round 3)

The user dropped feed signing for v1 and approved the Rust dependency list (only `time` is still
needed). All signing, key, trust-store, expiry and re-sign steps were removed above; validation
replaces verification. This amendment was not independently reviewed.

### Confirmed decisions (2026-12-25, user confirmed Q1–Q4)

- **Q1:** The server resolves the pool (built-in + remote − retired) and streams it to desktop web and
  mobile web; local triggers stay web-only in v1.
- **Q2:** Every built-in moment must have an end date (`window.to`).
- **Q3:** Mobile web shows only `url` CTAs in v1.
- **Q4:** No moments on the no-active-thread screen (`ChatViewEmptyState`) in v1.

### Remaining blocker

1. The user confirms in the Cloudflare dashboard: production branch `marketing`, the root directory,
   and that the install command resolves workspace packages (blocks Phase 4 only).
