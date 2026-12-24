import type { TimestampFormat } from "@bigbud/contracts/core/settings.ts";

function deviceClock() {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  } catch {
    return undefined;
  }
}

/** Probe the device locale, not the locale chosen for a panel's date labels. */
export function resolveHour12(format: TimestampFormat): boolean {
  return format === "locale" ? systemHour12(deviceClock()) : format !== "24-hour";
}

function systemHour12(options: Intl.ResolvedDateTimeFormatOptions | undefined) {
  if (typeof options?.hour12 === "boolean") return options.hour12;
  return options?.hourCycle !== "h23" && options?.hourCycle !== "h24";
}

const styles = {
  time: { hour: "numeric", minute: "2-digit", second: "2-digit" },
  minutes: { hour: "numeric", minute: "2-digit" },
  weekday: { weekday: "short", hour: "numeric", minute: "2-digit" },
  "date-time": {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  },
  "short-date-time": { dateStyle: "medium", timeStyle: "short" },
  "long-date-time": { dateStyle: "long", timeStyle: "short" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const clocks = new Map<string, Intl.DateTimeFormat>();
let lastZone: string | undefined;
let lastLocale: string | undefined;

export function deviceTimeZone(): string | undefined {
  return deviceClock()?.timeZone;
}

export function formatClock(
  value: string | Date | number,
  format: TimestampFormat,
  style: keyof typeof styles,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "Invalid Date";
  const device = deviceClock();
  if (device?.timeZone !== lastZone || device?.locale !== lastLocale) {
    clocks.clear();
    lastZone = device?.timeZone;
    lastLocale = device?.locale;
  }
  const hour12 = format === "locale" ? systemHour12(device) : resolveHour12(format);
  const key = `${style}:${hour12}`;
  const cached = clocks.get(key);
  if (cached) return cached.format(date);
  const options = { ...styles[style], hour12 };
  try {
    const formatter = new Intl.DateTimeFormat(undefined, options);
    clocks.set(key, formatter);
    return formatter.format(date);
  } catch {
    // Native Date formatting can still work when Intl probing is unsupported.
    return date.toLocaleString("en-US", { ...options, hour12: format !== "24-hour" });
  }
}
