# Publishing home moments

Home moments are the short messages (with an optional link or action and an optional built-in
effect) shown on the new-chat home screen, in mobile web and on the marketing home page. This
runbook covers authoring them, publishing the remote feed with the marketing site and switching
everything off. The design and its decisions are in
[the home moments plan](../plans/2026-12-25-home-moments-plan.md).

## How moments reach people

| Source               | Authored in                            | Generated file (committed)                           | Reaches                                                                 |
| -------------------- | -------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| Built-in             | `content/moments/bundled/<id>.toml`    | `packages/shared/src/moments/bundled.generated.json` | Ships inside the app build; changes need an app release                 |
| Remote feed          | `content/moments/remote/<id>.toml`     | `apps/marketing/public/moments/v1/feed.json`         | Served at `https://bigbud.app/moments/v1/feed.json` by Cloudflare Pages |
| Retired built-in ids | `content/moments/remote/_retired.toml` | The feed's `retiredIds`                              | Hides built-in moments while a server holds the feed                    |
| Local triggers (web) | Code in `@bigbud/shared/moments/local` | None                                                 | Desktop web only                                                        |

- Each bigbud server (desktop and remote backends) fetches the feed at startup and about hourly,
  validates it and streams the resolved pool (built-in minus `retiredIds`, plus feed moments) to
  desktop web and every connected mobile-web client. Browsers never fetch the feed.
- A server accepts a feed only when its `generatedAt` is newer than the one it holds and at most
  24 hours ahead of the server's clock. `moments:build` refuses a `--now` further ahead, and
  `moments:validate` rejects a committed `feed.json` stamped further ahead, so a wrong stamp can
  never outrank later fixes or the kill switch. The feed is
  kept in memory only: nothing is cached or persisted, and a restarted server without internet
  shows built-in moments only.
- The marketing build reads the committed feed, fails on an invalid feed, and renders one live
  moment whose `audience.platforms` explicitly lists `"marketing"`, picked at build time. Moments
  without an audience are for the app and never appear on the site. Ornaments are not shown on the
  site.
- The site picks its moment when it is built, not when a page loads. Redeploy the site (for example
  re-run the Cloudflare Pages deployment) when a marketing moment's window opens or ends, or the old
  pick keeps showing until the next deploy.
- Many moments can be live at once (feed cap 50). Clients pick one at random, weighted by
  `weight`, each time the home view appears. Publishing adds to the pool; a moment left out of the
  latest feed disappears everywhere, even from a screen that shows it.

## No signing in v1

The feed is not signed. Protection comes from HTTPS, strict validation in the server and the
marketing build (schema, 64 KiB size cap, counts, plain-text messages, the link allowlist
`bigbud.app`, `www.bigbud.app` and `github.com/youpele52/bigbud/**`) and the kill switch. Someone
who takes over the Cloudflare account, the `marketing` branch or the domain could still show their
own plain text with allowlisted links until the feed is fixed. Signing can be added later as a
new top-level feed field without breaking older apps.

## Changing the schema

Older apps validate the feed strictly. Adding a new value to any closed list (`slot`,
`audience.platforms`, `effect.intensity`, `ornament.anchor`, `window.timezone`) makes every older app
reject the **whole** feed, not just that moment. Only new effect and ornament presets and new CTA
action types degrade gracefully (older apps skip the effect, ornament or CTA). Any other schema
change needs a `schemaVersion` bump with a new feed path (for example `/moments/v2/feed.json`, the
old feed kept for older apps), and an app release that reads it must ship first.

Duplicate keys inside a JSON object are accepted and the last value wins, in both the Rust and the
TypeScript validators; `bun run moments:build` never writes them.

## Authoring a moment

Write one TOML file per moment, named `<id>.toml` (lowercase kebab case, at most 64 characters):

```toml
id = "release-0-6"
weight = 2            # optional, 1-10, default 1
slot = "home"

[window]
from = "2027-02-01T09:00:00Z"   # utc: RFC 3339 with Z
to = "2027-02-14T23:59:59Z"     # optional for remote moments, required for built-in ones
timezone = "utc"                # or "local": YYYY-MM-DDTHH:MM:SS on the viewer's clock

[audience]                      # optional; every listed field must match
platforms = ["desktop", "mobileWeb", "marketing"]

[message]
title = "bigbud 0.6 is out"     # plain text, at most 80 characters
body = "Faster threads and a new Git panel."   # optional, at most 240

[cta]                           # optional
label = "Read the changelog"    # at most 32 characters
action = { type = "url", href = "https://bigbud.app/changelog" }

[effect]                        # optional: snow, confetti-burst, glow, shimmer, sparkle
preset = "sparkle"
intensity = "low"               # low or medium
```

Other CTA actions are `{ type = "whatsNew" }`, `{ type = "settings", route = "..." }` and
`{ type = "prefill", text = "..." }`; they show on desktop only (mobile web and the site show only
`url`). `[ornament]` (`santa-hat`, `party-hat`, `sparkle-badge`, `anchor = "logo"`) decorates the app
logo. Keep copy short, calm and useful.

## Commands

Every command needs cargo locally; Cloudflare Pages builds never run cargo. All of them are listed
in [docs/COMMANDS.md](../COMMANDS.md#home-moments-content).

| Bun                                                                    | just                         | What it does                                                                    |
| ---------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------- |
| `bun run moments:validate`                                             | `just moments-validate`      | Validates `remote/` and `bundled/` (built-in moments must have `window.to`)     |
| `bun run moments:build`                                                | `just moments-build`         | Writes `feed.json` from `remote/`, leaving out ended moments; new `generatedAt` |
| `bun run moments:build --empty`                                        | `just moments-build --empty` | Kill switch: a feed with no moments (keeps `retiredIds`)                        |
| `bun run moments:bundle`                                               | `just moments-bundle`        | Writes the built-in moments file from `bundled/`                                |
| `bun run moments:preview --at 2027-02-01T10:00:00Z --platform desktop` | `just moments-preview ...`   | Prints the moments a viewer would see and each pick probability                 |

To try a feed in desktop development, serve a test feed locally and start the dev server with
`BIGBUD_MOMENTS_FEED_URL=http://127.0.0.1:<port>/feed.json`. The override works only for a dev
server (`devUrl` set); packaged apps always use `https://bigbud.app/moments/v1/feed.json`.

## Publishing a remote moment (content-only path)

1. Add or edit `content/moments/remote/<id>.toml`.
2. Run `bun run moments:validate`, then `bun run moments:build`.
3. Check it with `bun run moments:preview --at <time> --platform <desktop|mobileWeb|marketing>`.
4. Optionally check the site: `bun run --cwd apps/marketing build`, then look for
   `class="home-moment"` in `apps/marketing/dist/index.html`. The build's `prebuild` step rewrites
   `apps/marketing/public/data/downloads.json`; do not commit that change with moments content.
5. Commit only `content/moments/remote/**` and `apps/marketing/public/moments/**`.
6. With the user's explicit approval, push that commit straight to `marketing`. Cloudflare Pages
   deploys it; servers pick it up within about an hour (or at their next start).
7. In the same session, cherry-pick the commit to `dev` and `main` so the branches do not drift.

Any commit that touches other paths goes through the normal release sync instead. The
`Moments (marketing)` GitHub workflow validates the content on every push to `marketing` and
reports which pushed commits were content-only; it cannot block a deploy.

Never restore an older `feed.json` with `git revert` or `git checkout`: its older `generatedAt`
makes every server ignore it. Change the TOML and run `bun run moments:build` again instead.

## Removing a moment

- **Remote moment:** delete its TOML file (or shorten `window.to`), rebuild and publish. It
  disappears from every server's pool at the next fetch.
- **Built-in moment:** add its id to `content/moments/remote/_retired.toml` (`ids = ["<id>"]`),
  rebuild the feed and publish. Servers hide it while they hold that feed. A server that cannot
  reach the feed still shows it until its mandatory `window.to`; remove it from `bundled/` (and run
  `bun run moments:bundle`) for the next app release.

## Kill switch

1. Run `bun run moments:build --empty` and publish the result through the content-only path. Every
   server drops all remote moments and the retired built-in ones at its next fetch; the site shows
   none after the deploy.
2. To stop a server fetching at all, set `BIGBUD_MOMENTS_FEED=off` in its environment and restart
   it (built-in moments keep working).
3. People can turn moments off themselves in Settings → Appearance → Moments (`Off` also stops that
   server's fetching).

To undo the kill switch, run `bun run moments:build` and publish again.

## Before the first publish

The Cloudflare Pages settings are not verified from the repository. Check in the dashboard that the
production branch is `marketing`, note the root directory and the install and build commands, and
confirm that the install resolves workspace packages (`@bigbud/shared`, `@bigbud/moments-ui`). Then
run those same commands in a clean checkout, without cargo, and check that
`apps/marketing/dist/moments/v1/feed.json` and the rendered moment exist.
