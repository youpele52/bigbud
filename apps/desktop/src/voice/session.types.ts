import type { WebContents } from "electron";
import type { VoiceEvent } from "@bigbud/contracts/voice";
import type { Indicator } from "./indicator";
import type { VoiceTarget } from "./target";

export function sendVoice(owner: WebContents, event: VoiceEvent) {
  if (!owner.isDestroyed()) owner.send("voice:event", event);
}
export interface KeyboardGesture {
  token: string;
  hold: boolean;
  valid: () => boolean;
  confirm: (renew: () => void) => void;
}
export interface Session {
  id: string;
  owner: WebContents | null;
  indicator?: Indicator;
  target?: VoiceTarget;
  preview: boolean;
  grant: string | null;
  finalReceived?: boolean;
  gesture?: KeyboardGesture;
  submitted?: boolean;
  challenge?: number;
  release: () => void;
}
