# bigbud

<p align="center">
  <img src="apps/desktop/resources/icon.png" alt="bigbud logo" width="80">
</p>

**Switch agents. Not workspaces.**

bigbud is an AI workspace for knowledge work, from researching an idea to writing a report or building software. Use the agents you already like and keep your chats, files, and notes together. When a task needs more than a reply, your agent can browse the web or, with your permission, work directly in your desktop apps.

## Table of Contents

- [Features](#features)
- [Quick Install](#quick-install)
  - [Desktop App](#desktop-app)
  - [From Source](#from-source)
- [Provider Setup](#provider-setup)
- [Maintenance](#maintenance)
- [Orchestra and Agent Coordination](#orchestra-and-agent-coordination)
- [Search and Quick Open](#search-and-quick-open)
- [Remote Projects](#remote-projects)
- [Remote Backends](#remote-backends)
- [Mobile Companion](#mobile-companion)
- [Scheduled Tasks](#scheduled-tasks)
- [Workspace Tools](#workspace-tools)
- [Terminal](#terminal)
- [Computer Use](#computer-use)
- [Speech to Text](#speech-to-text)
- [Inyosira](#inyosira)
- [System Monitor](#system-monitor)
- [Usage Dashboard](#usage-dashboard)
- [Games](#games)
- [Desktop vs Web](#desktop-vs-web)
- [Documentation](#documentation)
- [Development](#development)
  - [Desktop Packaging](#desktop-packaging)
- [Status](#status)

## Features

- **[Orchestra and agent coordination](#orchestra-and-agent-coordination)** — Run agents in parallel, hand work from one to another, and coordinate chats across projects.
- **[Search and Quick Open](#search-and-quick-open)** — Find past conversations, terminal output, and files without remembering where you left them.
- **Work across devices** — Open [remote folders over SSH](#remote-projects), run bigbud on [your own Linux server](#remote-backends), or check in from [your phone](#mobile-companion).
- **[Multiple providers](#provider-setup)** — Use Codex, Claude, Copilot, OpenCode, Pi, Cursor, and more from one workspace.
- **[Workspace tools](#workspace-tools)** — Keep your browser, files, git changes, notes, Kanban board, and terminal beside your chat.
- **[Inyosira](#inyosira)** — Give your attention to the chats that need it now and set the rest aside.
- **[Scheduled tasks](#scheduled-tasks)** — Set up recurring agent work and review each run when it finishes.
- **Stay in control of each chat** — Follow streamed output and tool activity, answer questions and approvals, pin important chats, or branch a conversation to explore a different direction.
- **[Computer Use](#computer-use) and [voice dictation](#speech-to-text)** — Let an agent work with a browser or desktop app, or speak a prompt instead of typing it.

<p align="center">
  <img src="docs/images/screenshot-chat.png" alt="bigbud Chat Interface" width="100%" />
</p>

## Quick Install

### Desktop App

Download the latest version for your platform at **[bigbud.app/download](https://bigbud.app/download/)**.

Alternatively, install via terminal:

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/youpele52/bigbud/main/apps/marketing/public/install.sh | sh
```

**Windows:**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/youpele52/bigbud/main/apps/marketing/public/install.ps1 | iex"
```

### From Source

Install Node.js 24.13.1 or later in the 24.x series, Bun 1.3.9 or later in the 1.x series, and Rust via rustup. The repository selects the Rust version for you.

```bash
git clone https://github.com/youpele52/bigbud.git
cd bigbud
bun install
bun dev
```

Open the web URL printed by the dev runner. The default is [`http://localhost:5733`](http://localhost:5733), but the runner can shift ports if one is busy.

For desktop development:

```bash
bun dev:desktop
```

## Provider Setup

1. Open **Settings → Providers** and choose a provider you want to use.
2. Follow its setup prompt to sign in or add credentials. bigbud shows what’s already configured.
3. Start a chat and pick your model in the composer.

You only need one provider to get started. Copilot setup can reuse an existing runtime or install one for you. Pi is included; connect the model provider you want to use.

## Maintenance

In the main desktop window, open **Settings → Maintenance** to set the check interval, choose a download window, update the tools bigbud uses, or opt individual installations into background updates. Only eligible desktop builds default to automatic updates. [See supported tools, recovery and what happens when an update fails](docs/MAINTENANCE.md).

## Orchestra and Agent Coordination

Open **Quick actions → Orchestrate** to split a task between agents, run them in parallel, or pass work from one to the next. From a chat, you can also ask a supported agent to start or message a chat in another project. Replies come back to the conversation that asked, and bigbud asks for permission when the agent needs access you haven’t granted.

When starting a new chat through an agent, you can ask for a specific model and reasoning effort: “Start a new Opus thread at high effort.” bigbud applies the tier only when the model advertises it for that target. The child’s model-choice notice says what was configured or why the request wasn’t applied. Configured effort isn’t confirmation that the provider used it. If a tier is unavailable or unknown, the child keeps the selected model’s normal effort. This doesn’t change existing chats.

## Search and Quick Open

- **`Cmd/Ctrl+F`** searches conversations, projects, recent terminal output, and files. It can include your computer and already connected remote hosts, depending on your file access settings. When a terminal is focused, it searches that terminal instead.
- **`Cmd/Ctrl+P`** opens the command palette and finds files by name in your projects and across permitted local and connected remote locations.

Open **Settings → Keybindings** to search actions, record shortcuts, check for conflicts or restore defaults. The desktop voice shortcut is a separate device preference. See [editing shortcuts](docs/KEYBINDINGS.md#editing-shortcuts) for conditional rules and older servers.

## Remote Projects

Open a folder on another machine from **Remote Workspaces** in the sidebar without moving your whole bigbud setup there. Pick a saved SSH host or add one, then choose the folder you want to work in.

**Direct SSH** is the default for new workspaces and needs no bigbud agent on the host. Both connection methods can edit supported text files. Choose the **bigbud remote agent** for reattachable remote terminals or larger, resumable transfers. Existing workspaces keep their saved connection method.

## Remote Backends

To run bigbud itself on a Linux server or VM you own, set up a **remote backend**. This is different from opening a folder over SSH: the server runs your chats, providers, and terminals so work can continue when your laptop disconnects. Once the server is set up, use **Open remote backend** in the desktop sidebar to open it in its own window.

When connected to a remote backend, use **Settings → Remote → Peer hosts** to pair another bigbud server you trust. An agent can hand it a task and follow its progress without your laptop staying online.

## Mobile Companion

Open **Settings → Remote → Mobile Remote**, enable mobile remote control and choose **Create pairing link**. Scan the QR code or open the private link on your phone. On your phone, you can check chats, send prompts, answer questions and approvals, and review diffs. Use [the Tailscale pairing guide](https://github.com/youpele52/bigbud/blob/main/docs/REMOTE_ACCESS.md#mobile-companion) to connect away from your local network. The companion controls an existing backend; it doesn’t run agents on your phone.

## Scheduled Tasks

Open **Scheduled** in the sidebar to set up recurring agent work. Describe what you want done and when, then review the schedule before enabling it. You can pause a task, run it on demand, or open its run history to see what happened.

## Workspace Tools

Open the right-panel launcher to keep the tools you need next to your chat:

- **Browser and Files** — Browse and annotate pages, reopen recent files and folders, preview media, and edit text locally or over SSH. A file can be read-only if the host can’t safely save it, the preview is incomplete, or the size, encoding or permissions prevent editing.
- **Transfers** — Open **Quick actions → Transfers** to follow copies between your computer and a remote workspace. Pause, resume or cancel where supported. See [transfer routes and limits](docs/reports/REMOTE_FILE_TRANSFERS.md#supported-routes-and-limits).
- **Git and Diff** — Review changes and history, annotate diffs, and switch a chat between worktrees. A running turn stays in its original checkout; new and queued prompts use the selected checkout.
- **Notes and Kanban** — Save decisions and drafts, track tasks, and let supported agents read or update notes and cards.

In chat, attach files or another thread for context, or select a passage and choose **Cite** to point your agent to the exact words. Use **Quick actions** to open **Sidecar** for a temporary second conversation or **Tasks** to follow a plan. Supported agents can also show interactive tables and diagrams directly in chat. Use `Cmd/Ctrl+W` to close the active right-panel tab when the terminal isn’t focused.

## Terminal

Open a terminal when you need one, split it into panes, or keep it running while you switch chats. You can also run a quick shell command from the composer with `!`, for example `!ls`. When a long-running command finishes in a pane you aren’t watching, bigbud can move its chat to **Needs you** and notify you.

**Preview:** Start bigbud with `BIGBUD_TERMINAL_HOST=1` to keep local and Direct SSH terminals running across backend restarts on supported systems. **Settings → Terminal → Keep terminals running after quitting** is separate and off by default.

## Computer Use

- **Built-in browser:** Supported agents can navigate, click, type, scroll, and take screenshots in bigbud’s browser on desktop or web. It doesn’t require enabling native desktop control.
- **Desktop apps:** Enable **Settings → AI → Computer Use** and follow the setup prompts. On macOS, agents can click, type, and use keyboard shortcuts once you grant the required permissions and set the chat to **Full access**. Accessibility enables control; Screen Recording allows captures. Windows and Linux support desktop control too, but available actions depend on the system and runtime. **Background** mode avoids taking focus; choose **Foreground** when the task needs it.
- **System browser:** If you prefer your usual browser over bigbud’s built-in one, system-browser interaction requires the desktop app, enabled Computer Use, and a chat in **Full access**.

Capturing or inspecting the desktop does not require Full access, but actions that change it do. **Full access is not a sandbox**; use it only for chats you trust with that level of access.

## Speech to Text

In desktop builds with **bigbud voice**, click the composer microphone or open **Settings → Voice** to set up dictation. Choose a compatible speech model already on your computer or download one. Speech recognition runs locally. No speech weights ship with the app, and no OpenAI API key is required. Review the resulting draft before sending it.

For dictation in other apps, use **Practice shortcut** to check your device shortcut without recording. On supported macOS and Windows systems, hold **Option+V** or **Alt+V**, respectively, and release V to finish. Choose **Tap to toggle** in **Settings → Voice** or **Settings → Keybindings** to press once to start and again to finish. Linux does not support global hold-to-talk; X11 supports global toggle after successful practice, while native Wayland has no global registration. The microphone button remains click-to-toggle. See [voice shortcut limits](docs/KEYBINDINGS.md#voice-shortcuts).

If direct insertion is unavailable, choose **Copy** and paste the result yourself. Standalone web does not include desktop dictation. Removing old speech credentials from local storage does not revoke the key at OpenAI.

Cleanup is off by default. Offline rules can remove English hesitations and restarts. If your text generation model uses Codex with local Ollama, you can separately allow it to check possible repeats in final English text. Dictation in other apps requires separate consent. Audio never goes to the text model.

**Reply readback (in development):** In desktop builds that include readback, activating bigbud voice can also turn on spoken replies. Review **Settings → Voice** before using it in a shared space. You can turn off readback independently of dictation. **Summary** is the default reading mode. It waits for each reply to finish and reads replies of 50 words or fewer directly. **Full** reads replies as they arrive. Your saved mode is preserved.

Readback includes inline code, paths and URLs by default, but skips fenced code blocks. You can change each option separately under **Settings → Voice → Reading options**. Existing choices are preserved.

Use **Preview voice** to hear a sample without sharing chat text or enabling the microphone. If your selected voice disappears, use **Refresh voices** or choose another installed voice. In **Full** mode you can replay a completed reply, including a long reply shown as a preview. If text that has already been spoken changes, playback stops so you can replay the corrected reply.

For more natural English voices, open **Settings → Voice** and choose one under **Text to speech models**. bigbud suggests these free models but doesn’t include them; you download only the ones you want:

| Model                        | Voices | Good to know                                                               |
| ---------------------------- | ------ | -------------------------------------------------------------------------- |
| Kokoro INT8                  | 54     | Recommended                                                                |
| Kitten Nano INT8             | 8      | Recommended; the smallest download                                         |
| Kitten Micro and Kitten Mini | 8 each | Larger versions of Kitten                                                  |
| Kokoro full quality          | 54     | The uncompressed version of Kokoro; larger download                        |
| Pocket TTS                   | 2      | Made by Kyutai; reads at its own speed, so the speaking rate doesn’t apply |

The first download includes shared speech files. Select **Use this model**, then pick a speaker under **Voice & playback**. Downloading alone doesn’t switch voices. To remove a model you’re using, select **Deselect** first. bigbud also finds matching models from other bigbud builds on the same computer, or in a folder you add with **Choose model folder**, and never deletes those files. The models work on macOS, Windows x64 and Linux x64. On other systems, bigbud uses your computer’s own voices.

For longer replies, **Summary** first tries the local Ollama model selected through Codex in **Settings → AI → Text generation model**. **Use chat model as fallback** is on by default. If local summarization is unavailable, bigbud can send the completed assistant reply (not your chat history) to the same provider and model that answered. This separate request can count toward usage limits or incur charges. Turn off fallback in **Settings → Voice** to keep summaries local.

Fallback supports verified CLIProxy connections, local Ollama, and supported direct Codex or Claude API-key connections. Subscription-only sessions and remote provider runtimes aren’t supported. If bigbud can’t verify the route or generate a recap, choose **Read full response** to hear the reply instead. It won’t play the full long reply automatically.

On macOS, allow microphone access when prompted. If you previously denied it, you can restore it in **System Settings → Privacy & Security → Microphone**.

<p align="center">
  <img src="docs/images/screenshot-settings.png" alt="bigbud Provider Settings" width="100%" />
</p>

## Inyosira

Inyosira means **breathe**. Not everything needs your attention right now. Switch from **Projects** to **Inyosira** in the sidebar to keep what matters in view, see when a chat needs you, and set the rest aside.

- **Present** — Keep the chats you're working on in view.
- **Needs you** — Find chats waiting for an answer or approval.
- **Later** — Set aside chats that can wait. Snooze one to bring it back to **Needs you** when you're ready.
- **Done** — Clear finished work from your active list without archiving or deleting it.

Move chats between groups yourself, or turn on **Keep Present focused** to move inactive chats out of the way while keeping active work in view.

![Inyosira sidebar in bigbud](https://assets.bigbud.app/content/Inyosira%202.png)

## System Monitor

Open **System Monitor** from the desktop sidebar to see what's keeping your computer busy. Check CPU, memory, storage, and network activity, or switch to the **bigbud** tab to see what the app itself is using. Search running processes and sort them by CPU or memory to find what's consuming the most resources.

You can also select a connected Linux SSH workspace in **System Monitor** or the **System** side panel to see the remote computer's CPU, memory, storage, and network activity. Monitoring uses read-only SSH commands and doesn't require installing the bigbud remote agent.

![System Monitor showing computer resource usage](https://assets.bigbud.app/content/system%20monitor.png)

![System Monitor showing bigbud resource usage](https://assets.bigbud.app/content/system%20monitor%20bigbud.png)

## Usage Dashboard

Open **Usage** from the sidebar to see where your tokens go. Track usage over time and compare providers and models using activity stored on your device. For supported providers, you can also see how much of your subscription allowance remains and when it resets.

On desktop, switch to **Local history** to include activity recorded in supported providers’ local session files. bigbud asks before reading those files. Switch back to **bigbud** for activity recorded by the workspace itself. These are different views, not totals to add together.

![Usage dashboard showing the token breakdown by provider and model](https://assets.bigbud.app/content/Screenshot%202026-07-08%20at%2022.46.04.png)

![Subscription limits in the Usage dashboard](https://assets.bigbud.app/content/Subscription%20limits.png)

## Games

Open **Games** from the sidebar to play free browser games, from quick puzzles to arcade classics, while your agent keeps working in the background.

![Games catalog in bigbud](https://assets.bigbud.app/content/bigbud.app%20games.png)

## Desktop vs Web

|                     | Desktop                                        | Web                         |
| ------------------- | ---------------------------------------------- | --------------------------- |
| **Installation**    | Native installer                               | `bun dev` or self-hosted    |
| **Server**          | Bundled locally, or connect to your own        | Connects to a bigbud server |
| **Native features** | OS notifications, system tray, desktop control | Browser-based only          |
| **Best for**        | Everyday use                                   | Browser access, development |

## Documentation

- [AGENTS.md](./AGENTS.md) — Agent instructions and package overview
- [Development documentation](./docs/development/README.md) — Architecture, runtime modes, scripts, glossary, and contribution guidance
- [docs/CHANGELOG.md](./docs/CHANGELOG.md) — Recent project changes and grouped release history
- [Contributing](./docs/development/CONTRIBUTING.md) — Contribution guidelines
- [docs/KEYBINDINGS.md](./docs/KEYBINDINGS.md) — Keyboard defaults and configuration
- [docs/COMMANDS.md](./docs/COMMANDS.md) — Complete Bun and just command reference
- [docs/REMOTE_ACCESS.md](./docs/REMOTE_ACCESS.md) — Mobile pairing and remote server access
- [docs/THREAD_RETENTION.md](./docs/THREAD_RETENTION.md) — Cleanup, protections, and recovery
- [Release guide](./docs/development/release.md) — Release workflow & signing
- [Observability](./docs/development/observability.md) — Diagnostic setup and workflows

## Development

Common commands are listed below. See [Commands](./docs/COMMANDS.md) for every root and workspace script, focused invocation examples, and the Bun-to-just mapping.

Use Bun directly or install just and use the equivalent recipes. Run `just` or `just --list` to see available commands; Bun scripts remain unchanged underneath.

| Task                         | Bun                      | just                  |
| ---------------------------- | ------------------------ | --------------------- |
| Install dependencies         | `bun install`            | `just install`        |
| Start development stack      | `bun run dev`            | `just dev`            |
| Start desktop development    | `bun run dev:desktop`    | `just dev-desktop`    |
| Start server development     | `bun run dev:server`     | `just dev-server`     |
| Start web development        | `bun run dev:web`        | `just dev-web`        |
| Start mobile web development | `bun run dev:mobile-web` | `just dev-mobile-web` |
| Build desktop                | `bun run build:desktop`  | `just build-desktop`  |
| Check formatting             | `bun run fmt:check`      | `just fmt-check`      |
| Lint                         | `bun run lint`           | `just lint`           |
| Check types                  | `bun run typecheck`      | `just typecheck`      |
| Run Vitest suite             | `bun run test`           | `just test`           |

```bash
# Full dev stack (contracts + server + web + mobile web)
bun dev

# Individual apps
bun dev:server
bun dev:web
bun dev:desktop

# Run checks
bun fmt
bun lint
bun typecheck
bun run test   # Use this, not "bun test"
```

### Desktop Packaging

```bash
bun dist:desktop:dmg:arm64   # macOS Apple Silicon
bun dist:desktop:dmg:x64     # macOS Intel
bun dist:desktop:linux       # Linux AppImage
bun dist:desktop:win         # Windows NSIS installer
```

## Status

bigbud is actively used and maintained. See the [changelog](https://bigbud.app/changelog/) for recent updates.

We're not accepting external code contributions at the moment. Bug reports and feature requests are welcome as issues, and pull requests are for detailed implementation plans only. See [the contribution guide](https://github.com/youpele52/bigbud/blob/main/docs/development/CONTRIBUTING.md) for details.
