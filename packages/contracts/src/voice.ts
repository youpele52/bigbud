export interface VoiceModel {
  id: string;
  name: string;
  bytes: number;
  languages: string[];
  live: boolean;
  compatible?: boolean;
  sha256?: string;
  installed: boolean;
  external: boolean;
  license: string;
  repository: string;
}
export interface VoicePreferences {
  enabled: boolean;
  global: boolean;
  paused: boolean;
  shortcut: string;
  activation?: "hold" | "toggle";
  activationAcknowledged?: boolean;
  language: string;
  model: string | null;
  device: string | null;
  preferLive?: boolean;
  previewMain: boolean;
  previewFloaty: boolean;
  previewExternal: boolean;
  waveform: boolean;
  cleanup: "off" | "local";
}
export interface VoiceState {
  preferences: VoicePreferences;
  models: VoiceModel[];
  recommended: string | null;
  measuredRecommendation?: string | null;
  devices: string[];
  microphone: string;
  shortcutActive: boolean;
  shortcutHoldSupported?: boolean;
  shortcutStatus?:
    | "inactive"
    | "pending"
    | "registered"
    | "local"
    | "conflict"
    | "reserved"
    | "permission"
    | "unavailable"
    | "unsupported"
    | "unverified";
  shortcutSuggestions?: string[];
  shortcutMessage?: string | null;
  shortcutPractice?: "waiting" | "pressed" | "passed" | "failed" | null;
  settingsReadOnly?: boolean;
  download: {
    model: string;
    received: number;
    total: number;
    stage: "downloading" | "verifying";
  } | null;
  status: "idle" | "starting" | "listening" | "finalizing";
  sessionId: string | null;
  scanning: boolean;
  error: string | null;
  externalDelivery: "automatic" | "copy";
  cleanupDestination?: string | null;
  cleanupAllowed?: boolean;
  externalCleanupAllowed?: boolean;
  cleaning?: boolean;
  warmingUp?: boolean;
  storage?: {
    freeBytes: number;
    managedBytes: number;
    folders: { id: string; name: string }[];
    forgotten: string[];
    partials: Record<string, number>;
  };
}
export type VoiceEvent =
  | { type: "state"; state: VoiceState }
  | { type: "setup" }
  | { type: "shortcut"; owner: string; activationId?: string }
  | { type: "partial"; id: string; stable: string; tentative: string }
  | { type: "level"; id: string; level: number }
  | { type: "final"; id: string; text: string }
  | { type: "cancelled"; id: string }
  | { type: "error"; id?: string; message: string };
export type VoiceCommand =
  | { type: "configure"; preferences: Partial<VoicePreferences> }
  | { type: "cleanup-consent"; scope: "chat" | "external"; enabled: boolean }
  | { type: "cleanup-status" }
  | { type: "storage"; action: "forget" | "restore" | "discard" | "forget-folder"; key: string }
  | { type: "use-original"; id: string }
  | {
      type:
        | "scan"
        | "setup"
        | "chooseFolder"
        | "permission"
        | "cancelDownload"
        | "export-disabled-v1"
        | "export-recovery"
        | "devices"
        | "accessibility";
    }
  | { type: "install" | "remove"; model: string }
  | { type: "focus"; owner: string | null }
  | { type: "shortcut-recording" | "shortcut-practice"; active: boolean }
  | { type: "shortcut-retry" }
  | {
      type: "shortcut-context";
      bindings: import("./server/keybindings").ResolvedKeybindingsConfig;
      revision: number;
    }
  | { type: "start"; id: string; practice?: boolean; activationId?: string }
  | { type: "stop" | "cancel"; id: string };
export interface VoiceBridge {
  getState(): Promise<VoiceState>;
  subscribe(listener: (event: VoiceEvent) => void): () => void;
  command(command: VoiceCommand): Promise<void>;
}
