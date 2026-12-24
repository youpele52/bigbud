import { type ProviderRecipe, userExecutable } from "../recipe.ts";

export const ohMyPiRecipe: ProviderRecipe = {
  kind: "ohMyPi",
  displayName: "oh-my-pi",
  provisionedBy: "user",
  components: [
    userExecutable({
      id: "omp-cli",
      description: "External oh-my-pi CLI",
      settingsKey: "providers.ohMyPi.binaryPath",
      commandNames: ["omp"],
    }),
  ],
  authReadiness: {
    module: "provider/Layers/OhMyPi/Provider.ts",
    exportName: "checkOhMyPi",
    userStep: "Run omp and configure a model provider.",
  },
  manual: {
    vendor: "oh-my-pi",
    installCommands: [
      "Follow the standalone installation instructions at https://github.com/can1357/oh-my-pi",
    ],
  },
  notes: ["Select the omp executable in Settings if it is not on PATH."],
};
