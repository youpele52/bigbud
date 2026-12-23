import { bundledComponent, type ProviderRecipe, userExecutable } from "../recipe.ts";

/**
 * Grok Build (persisted kind `cursor`): bigbud's ACP client drives the user's own Grok Build CLI
 * (`grok --no-auto-update agent stdio`) or the legacy Cursor CLI (`agent --trust acp`). Cursor's
 * CLI was merged into Grok Build 2.0; installing Grok repoints `agent` at it.
 */
export const cursorRecipe: ProviderRecipe = {
  kind: "cursor",
  displayName: "Grok Build",
  provisionedBy: "user",
  components: [
    bundledComponent({
      id: "acp-client",
      description: "bigbud ACP adapter and client support, inlined",
      packages: [],
    }),
    userExecutable({
      id: "cursor-agent-cli",
      description:
        "Grok Build CLI, launched as `grok agent stdio` (legacy Cursor CLI: `agent --trust acp`)",
      settingsKey: "providers.cursor.binaryPath",
      // Matches the `binaryPath` default: both installers link `agent`, and the runtime detects
      // whether it is Grok Build or the legacy CLI. Listing `grok` here would report a binary the
      // provider never launches.
      commandNames: ["agent"],
    }),
  ],
  authReadiness: {
    module: "provider/Layers/Cursor/Provider.ts",
    exportName: "checkCursorProviderStatus",
    userStep: "grok login (legacy Cursor CLI: agent login)",
  },
  manual: {
    vendor: "xAI (Grok Build)",
    installCommands: ["See vendor docs (Grok Build) to install the `grok` command"],
    docsUrl: "https://docs.grok.com/build/cli/headless-scripting#acp",
  },
  notes: [
    "The Grok Build and Cursor CLI installers are never run by bigbud.",
    "The default binary stays `agent`, which resolves to whichever CLI is installed.",
  ],
};
