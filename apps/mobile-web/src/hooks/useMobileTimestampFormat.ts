import type { TimestampFormat } from "@bigbud/contracts/core/settings.ts";
import { useSyncExternalStore } from "react";

const key = "bigbud:mobile:timestamp-format:v1";
const changed = "bigbud:mobile:timestamp-format-changed";
let sessionValue: TimestampFormat | undefined;

export const mobileClockLabels = {
  locale: "System default",
  "12-hour": "12-hour",
  "24-hour": "24-hour",
} as const satisfies Record<TimestampFormat, string>;

export function readMobileTimestampFormat(): TimestampFormat {
  if (sessionValue) return sessionValue;
  try {
    const value = window.localStorage.getItem(key);
    if (value === "12-hour" || value === "24-hour") return value;
  } catch {
    // Storage is optional for the pairing screen.
  }
  return "locale";
}

function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener("storage", notify);
  };
}

export function setMobileTimestampFormat(value: string | null) {
  if (value !== "locale" && value !== "12-hour" && value !== "24-hour") return;
  try {
    window.localStorage.setItem(key, value);
    sessionValue = undefined;
  } catch {
    sessionValue = value;
  }
  window.dispatchEvent(new Event(changed));
}

export function useMobileTimestampFormat(): TimestampFormat {
  return useSyncExternalStore(subscribe, readMobileTimestampFormat, () => "locale" as const);
}
