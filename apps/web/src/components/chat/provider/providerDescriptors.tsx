import { Orbit } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_KINDS,
  type ProviderKind,
  type ServerProvider,
} from "@bigbud/contracts";
import type { ReactNode } from "react";
import {
  providerAttachmentPolicy,
  type ProviderAttachmentPolicy,
} from "@bigbud/shared/providerAttachments";

import {
  ClaudeAI,
  CopilotIcon,
  CursorIcon,
  DevinIcon,
  type Icon,
  OpenAI,
  OpenCodeIcon,
  PiIcon,
} from "../../Icons";
import { AntigravityIcon } from "../../AntigravityIcon";
import { MuseIcon } from "./MuseIcon";
import {
  ANTIGRAVITY_BINARY_DESCRIPTION,
  ANTIGRAVITY_SETUP_URL,
  ANTIGRAVITY_SIGN_IN_INSTRUCTION,
} from "./antigravityProviderCopy";

export type ProviderSettingsPath =
  | {
      readonly kind: "binary";
      readonly placeholder: string;
      readonly description: ReactNode;
    }
  | {
      readonly kind: "config";
      readonly placeholder: string;
      readonly description: ReactNode;
    };

export interface ProviderCustomModelsDescriptor {
  readonly description: string;
  readonly placeholder: string;
  readonly example: string;
}

export interface ProviderDescriptor {
  readonly provider: ProviderKind;
  readonly label: string;
  readonly icon: Icon;
  readonly pickerAvailable: boolean;
  readonly isVisible: (providers: ReadonlyArray<ServerProvider> | undefined) => boolean;
  readonly supportsSubProviderID: boolean;
  /** When true, every selectable model must come from the server catalog. */
  readonly catalogAuthoritative: boolean;
  readonly settings: {
    readonly path: ProviderSettingsPath;
    readonly home?: {
      readonly key: "codexHomePath" | "opencodeV2ProfileRoot";
      readonly placeholder: string;
      readonly description: ReactNode;
    };
    readonly setupUrl?: string;
    /** Shown on the provider card while the snapshot reports `unauthenticated`. */
    readonly signInInstruction?: string;
  };
  readonly customModels: ProviderCustomModelsDescriptor | null;
  readonly traitsEnabled: boolean;
  readonly attachments?: ProviderAttachmentPolicy;
}

const visible = () => true;
const binary = (placeholder: string, description: ReactNode): ProviderSettingsPath => ({
  kind: "binary",
  placeholder,
  description,
});
const customModels = (
  providerLabel: string,
  placeholder: string,
  example: string,
): ProviderCustomModelsDescriptor => ({
  description: `Save additional ${providerLabel} model slugs for the picker and \`/model\` command.`,
  placeholder,
  example,
});

const DESCRIPTORS_BY_PROVIDER: Record<ProviderKind, ProviderDescriptor> = {
  opencodeV2: {
    provider: "opencodeV2",
    label: PROVIDER_DISPLAY_NAMES.opencodeV2,
    icon: OpenCodeIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: true,
    catalogAuthoritative: true,
    attachments: providerAttachmentPolicy("opencodeV2"),
    settings: {
      path: binary(
        "Automatic native TUI service discovery",
        "Connects only to your already-running shared native OpenCode service with your accounts and configuration. Native service discovery and required thread-tools ABI qualification are separate checks. No private-profile or SSH fallback is supported.",
      ),
    },
    customModels: null,
    traitsEnabled: true,
  },
  codex: {
    provider: "codex",
    label: PROVIDER_DISPLAY_NAMES.codex,
    icon: OpenAI,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: false,
    settings: {
      path: binary("Codex binary path", "Path to the Codex binary"),
      home: {
        key: "codexHomePath",
        placeholder: "CODEX_HOME",
        description: "Optional custom Codex home and config directory.",
      },
    },
    customModels: customModels("Codex", "your-codex-model-slug", "gpt-6.7-codex-ultra-preview"),
    traitsEnabled: true,
  },
  claudeAgent: {
    provider: "claudeAgent",
    label: PROVIDER_DISPLAY_NAMES.claudeAgent,
    icon: ClaudeAI,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: false,
    settings: { path: binary("Claude binary path", "Path to the Claude binary") },
    customModels: customModels("Claude", "your-claude-model-slug", "claude-sonnet-5-0"),
    traitsEnabled: true,
  },
  cliProxy: {
    provider: "cliProxy",
    label: PROVIDER_DISPLAY_NAMES.cliProxy,
    icon: ClaudeAI,
    pickerAvailable: true,
    isVisible: (providers) => {
      const snapshot = providers?.find((provider) => provider.provider === "cliProxy");
      return Boolean(snapshot?.enabled && snapshot.installed);
    },
    supportsSubProviderID: false,
    catalogAuthoritative: true,
    settings: {
      path: {
        kind: "config",
        placeholder: "CLIProxyAPI config path",
        description:
          "Path to the CLIProxyAPI configuration used by the isolated Claude-compatible client path.",
      },
      setupUrl: "https://help.router-for.me/introduction/quick-start.html",
    },
    customModels: null,
    traitsEnabled: true,
  },
  copilot: {
    provider: "copilot",
    label: PROVIDER_DISPLAY_NAMES.copilot,
    icon: CopilotIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: false,
    settings: {
      path: binary("Copilot binary path", "Path to the GitHub Copilot CLI binary"),
    },
    customModels: customModels("GitHub Copilot", "your-copilot-model-slug", "gpt-5"),
    traitsEnabled: true,
  },
  opencode: {
    provider: "opencode",
    label: PROVIDER_DISPLAY_NAMES.opencode,
    icon: OpenCodeIcon,
    pickerAvailable: false,
    isVisible: () => false,
    supportsSubProviderID: true,
    catalogAuthoritative: false,
    settings: { path: binary("OpenCode binary path", "Path to the OpenCode binary") },
    customModels: customModels("OpenCode", "your-opencode-model-slug", "claude-sonnet-4-6"),
    traitsEnabled: true,
  },
  pi: {
    provider: "pi",
    label: PROVIDER_DISPLAY_NAMES.pi,
    icon: PiIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: true,
    catalogAuthoritative: false,
    settings: { path: binary("Pi binary path", "Path to the Pi binary") },
    customModels: customModels("Pi", "your-pi-model-slug", "anthropic/claude-sonnet-4-20250514"),
    traitsEnabled: true,
  },
  ohMyPi: {
    provider: "ohMyPi",
    label: PROVIDER_DISPLAY_NAMES.ohMyPi,
    icon: (props) => <Orbit {...props} />,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: true,
    catalogAuthoritative: false,
    settings: { path: binary("omp binary path", "Path to the omp binary") },
    customModels: customModels(
      "oh-my-pi",
      "your-omp-model-slug",
      "anthropic/claude-sonnet-4-20250514",
    ),
    traitsEnabled: true,
  },
  cursor: {
    provider: "cursor",
    label: PROVIDER_DISPLAY_NAMES.cursor,
    icon: CursorIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: false,
    settings: {
      path: binary(
        "Grok Build binary path",
        "Path to the Grok Build CLI (`grok`), or the legacy Cursor `agent` CLI",
      ),
    },
    customModels: customModels("Grok Build", "your-grok-build-model-slug", "claude-sonnet-4-5"),
    traitsEnabled: true,
  },
  muse: {
    provider: "muse",
    label: PROVIDER_DISPLAY_NAMES.muse,
    icon: MuseIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: true,
    catalogAuthoritative: true,
    attachments: providerAttachmentPolicy("muse"),
    settings: {
      path: binary(
        "Muse binary path",
        "Path to the user-installed Muse CLI (muse). Sign in by running `muse` in a terminal and choosing browser sign-in; bigbud never signs in for you and never uses an API key instead. Contributor catalog models may use your content for product improvement — bigbud labels them and asks before project content is sent.",
      ),
      setupUrl: "https://dev.meta.ai/docs/muse-code",
    },
    customModels: null,
    traitsEnabled: true,
  },
  devin: {
    provider: "devin",
    label: PROVIDER_DISPLAY_NAMES.devin,
    icon: DevinIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: false,
    settings: {
      path: binary("Devin CLI binary path", "Path to the Devin CLI binary (devin CLI)"),
    },
    customModels: customModels("Devin", "your-devin-model-slug", "default"),
    traitsEnabled: true,
  },
  antigravity: {
    provider: "antigravity",
    label: PROVIDER_DISPLAY_NAMES.antigravity,
    icon: AntigravityIcon,
    pickerAvailable: true,
    isVisible: visible,
    supportsSubProviderID: false,
    catalogAuthoritative: true,
    settings: {
      path: binary("Antigravity CLI binary path", ANTIGRAVITY_BINARY_DESCRIPTION),
      setupUrl: ANTIGRAVITY_SETUP_URL,
      signInInstruction: ANTIGRAVITY_SIGN_IN_INSTRUCTION,
    },
    customModels: null,
    traitsEnabled: true,
  },
};

export const PROVIDER_DESCRIPTORS = PROVIDER_KINDS.map(
  (provider) => DESCRIPTORS_BY_PROVIDER[provider],
);

export const PROVIDER_DESCRIPTOR_BY_KIND = DESCRIPTORS_BY_PROVIDER;
export const PUBLIC_PROVIDER_DESCRIPTORS = PROVIDER_DESCRIPTORS.filter(
  (descriptor) => descriptor.provider !== "opencode",
);
export type ProviderPickerKind = ProviderKind;
export const PROVIDER_OPTIONS = PUBLIC_PROVIDER_DESCRIPTORS.map((descriptor) => ({
  value: descriptor.provider,
  label: descriptor.label,
  available: descriptor.pickerAvailable,
}));

export function getProviderDescriptor(provider: ProviderKind): ProviderDescriptor {
  return DESCRIPTORS_BY_PROVIDER[provider];
}

export function getVisibleProviderDescriptors(
  providers: ReadonlyArray<ServerProvider> | undefined,
): ReadonlyArray<ProviderDescriptor> {
  return PROVIDER_DESCRIPTORS.filter((descriptor) => descriptor.isVisible(providers));
}

export function providerSupportsSubProviderID(provider: ProviderKind): boolean {
  return DESCRIPTORS_BY_PROVIDER[provider].supportsSubProviderID;
}
