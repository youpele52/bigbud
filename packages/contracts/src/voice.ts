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
export interface ReadbackPreferences {
  enabled: boolean;
  acknowledged: boolean;
  mode: "full" | "summary";
  /**
   * @deprecated Ignored: voice always uses the text generation model chain. Accepted on load but
   * no longer written; its presence marks a file from the Summary-default releases, which the
   * desktop moves to Full once.
   */
  useChatModelFallback?: boolean;
  voice: string | null;
  rate: number;
  includeInlineCode?: boolean;
  includeCode: boolean;
  includePaths: boolean;
  includeUrls: boolean;
}
export type VoicePackId =
  | "kokoro"
  | "kitten"
  | "kitten-micro"
  | "kitten-mini"
  | "kokoro-full"
  | "pocket";
export interface VoicePack {
  id: VoicePackId;
  name: string;
  bytes: number;
  installed: boolean;
  external?: boolean;
  runtimeOnly?: boolean;
  damaged?: boolean;
  partial?: boolean;
  recommended: boolean;
  speakers: number;
  license: string;
  /** Attribution the licence requires. */
  credit?: string;
  /** True when the model ignores the speaking rate. */
  fixedRate?: boolean;
}
export interface ReadbackState extends ReadbackPreferences {
  runtimeRemovable?: boolean;
  packs?: VoicePack[];
  /** True when this OS/architecture has no pinned text to speech runtime. */
  packsUnsupported?: boolean;
  packDownload?: { id: VoicePackId; received: number; total: number };
  packError?: string | null;
  defaultVoiceId?: string;
  /** Absolute UTF-8 cursor acknowledged by the current playback job. */
  spokenBytes?: number;
  voices: { id: string; name: string; language: string }[];
  status: "idle" | "speaking" | "summarizing" | "paused";
  job?: string;
  replayMessageId?: string;
  summaryRecovery?: boolean;
  threadId?: string;
  turnId?: string;
  error?: string | null;
}
export type VoicePackCommand =
  | { type: "readback-pack-refresh" }
  | { type: "readback-pack-clear-runtime" }
  | {
      type: "readback-pack-install" | "readback-pack-remove" | "readback-pack-cancel";
      pack: VoicePackId;
    };
export type ReadbackCommand =
  | VoicePackCommand
  | { type: "readback-rate"; job: string; rate: number }
  | { type: "readback-configure"; preferences: Partial<ReadbackPreferences> }
  | { type: "readback-scan" | "readback-preview" }
  | {
      type: "readback-begin";
      backendId?: string;
      job: string;
      threadId: string;
      turnId: string;
      sessionEpoch: number;
    }
  | { type: "readback-stop" | "readback-pause" | "readback-resume"; job: string }
  | {
      type: "readback";
      backendId?: string;
      messageId?: string;
      sequence?: number;
      /** Absolute UTF-8 start of this bounded text window. */
      sourceOffset?: number;
      job: string;
      threadId: string;
      turnId: string;
      sessionEpoch: number;
      revision: number;
      text: string;
      final: boolean;
      mode?: "full" | "summary";
      replay?: boolean;
      /** Final, content-free notice: the reply needs verified paging before explicit replay. */
      summaryOverflow?: true;
    };
export interface VoicePreferences {
  enabled: boolean;
  dictationEnabled?: boolean;
  global: boolean;
  paused: boolean;
  shortcut: string;
  activation?: "hold" | "toggle";
  activationAcknowledged?: boolean;
  language: string;
  model: string | null;
  device: string | null;
  preferLive?: boolean;
  preloadModel?: boolean;
  previewMain: boolean;
  previewFloaty: boolean;
  previewExternal: boolean;
  waveform: boolean;
  cleanup: "off" | "local";
}
export interface VoiceState {
  readback?: ReadbackState;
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
  /** Dictation finished while an in-app text target (a terminal) held focus. */
  | { type: "insert"; id: string; target: string; text: string }
  | { type: "cancelled"; id: string }
  | { type: "error"; id?: string; message: string };
export type VoiceCommand =
  | ReadbackCommand
  | { type: "configure"; preferences: Partial<VoicePreferences> }
  | { type: "activate-voice"; preferences: Partial<VoicePreferences> }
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
  /** Registers the focused in-app surface that takes plain text, e.g. a terminal pane. */
  | { type: "text-target"; target: string | null }
  | { type: "inserted"; id: string; delivered: boolean }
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
