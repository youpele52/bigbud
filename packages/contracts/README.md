# `@bigbud/contracts`

Shared schemas, types and constants for bigbud clients, the desktop bridge and the server. Keep runtime behaviour in the owning application or `@bigbud/shared`.

## Import from the defining module

Prefer explicit package subpaths for new code. The [package export map](package.json) has both named aliases and wildcard paths. For wildcard entries that map directly into `src`, include the source extension.

```ts
import { SELECTABLE_PROVIDER_KINDS } from "@bigbud/contracts/constants/provider.constant.ts";
import { DEFAULT_MODEL } from "@bigbud/contracts/core/model";
import type { ClientSettings } from "@bigbud/contracts/settings";
import type {
  ModelSelection,
  ProviderKind,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider";
import { WsRpcGroup } from "@bigbud/contracts/server/rpc.ts";
import type { GitStatusResult } from "@bigbud/contracts/workspace/git.results.ts";
```

Use `SELECTABLE_PROVIDER_KINDS` for new choices, then check availability for the target. `PROVIDER_KINDS` also includes the retired `opencode` identifier so stored history remains readable. `DEFAULT_MODEL` is the Codex default, not a universal model for every provider. See [provider constants](src/constants/provider.constant.ts) and [model defaults](src/constants/model.constant.ts).

The legacy package root still resolves through [src/index.ts](src/index.ts) for types and ESM imports. CommonJS `require("@bigbud/contracts")` loads the built `dist/index.cjs`; run `bun run build:contracts` from the repository root when that output is needed. Avoid new barrel imports in the server and web apps.

## Where to look

- [constants](src/constants/) and [core](src/core/): shared identifiers, settings, model definitions and base schemas.
- [orchestration](src/orchestration/): provider selections, commands, events and orchestration state.
- [server](src/server/): RPC groups, mobile contracts, IPC and keybindings.
- [workspace](src/workspace/), [transfer](src/transfer/) and [terminal-owner](src/terminal-owner/): project files, Git, transfers and terminals.
- [search](src/search/), [system-monitor](src/system-monitor/) and [voice](src/voice.ts): search, resource monitoring and desktop voice contracts.

Check the [command reference](../../docs/COMMANDS.md) for package checks and builds.
