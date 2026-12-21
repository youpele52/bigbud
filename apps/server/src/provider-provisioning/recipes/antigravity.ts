import { bundledComponent, type ProviderRecipe, userExecutable } from "../recipe.ts";

/** Antigravity: bigbud's ACP client drives the user's own Antigravity CLI (`agy acp`). */
export const antigravityRecipe: ProviderRecipe = {
  kind: "antigravity",
  displayName: "Antigravity",
  provisionedBy: "user",
  components: [
    bundledComponent({
      id: "acp-client",
      description: "bigbud ACP adapter and client support, inlined",
      packages: [],
    }),
    userExecutable({
      id: "antigravity-cli",
      description: "Antigravity CLI, launched as `agy acp` in a private bigbud profile",
      settingsKey: "providers.antigravity.binaryPath",
      commandNames: ["agy"],
    }),
  ],
  authReadiness: {
    module: "provider/Layers/Antigravity/Provider.ts",
    exportName: "checkAntigravityProviderStatus",
    // D3(a): the private profile shares agy's keyring sign-in, so one login is enough.
    userStep: "Run `agy login` once in a terminal",
  },
  manual: {
    vendor: "Google (Antigravity)",
    installCommands: ["See vendor docs (Google Antigravity CLI) to install the `agy` command"],
    docsUrl: "https://antigravity.google/docs/install/",
  },
  notes: [
    "The Antigravity CLI's own installer script is never run by bigbud.",
    "bigbud never reads or copies Google credentials; sign-in stays in agy's own flow.",
  ],
};
