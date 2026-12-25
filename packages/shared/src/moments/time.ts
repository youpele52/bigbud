/**
 * Fixed-format moment timestamps, mirroring `crates/bigbud-moments/src/time.rs`.
 *
 * - UTC: exactly `YYYY-MM-DDTHH:MM:SSZ`.
 * - Local: exactly `YYYY-MM-DDTHH:MM:SS`, a floating wall-clock time compared
 *   against the viewer's local clock.
 *
 * Both parse to "field milliseconds": the fields read as if they were UTC. For
 * UTC bounds that is the real instant; for local bounds it is compared with
 * {@link floatingMs} of now, which encodes the viewer's wall clock the same way
 * (so DST gaps cannot shift a local bound).
 */
import type { MomentTimezone, MomentWindow } from "@bigbud/contracts/moments/feed";

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function fieldsToMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function parseFields(value: string): number | undefined {
  const match = SHAPE.exec(value);
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined;
  const daysInMonth = new Date(fieldsToMs(year, month + 1, 1, 0, 0, 0) - 86_400_000).getUTCDate();
  if (day < 1 || day > daysInMonth) return undefined;
  return fieldsToMs(year, month, day, hour, minute, second);
}

/** Milliseconds of a `YYYY-MM-DDTHH:MM:SSZ` instant, or `undefined` when malformed. */
export function parseMomentUtc(value: string): number | undefined {
  return value.endsWith("Z") ? parseFields(value.slice(0, -1)) : undefined;
}

/** Field milliseconds of a floating `YYYY-MM-DDTHH:MM:SS`, or `undefined`. */
export function parseMomentLocal(value: string): number | undefined {
  return parseFields(value);
}

export function parseMomentBound(value: string, timezone: MomentTimezone): number | undefined {
  return timezone === "utc" ? parseMomentUtc(value) : parseMomentLocal(value);
}

/** The viewer's local wall clock at `now`, encoded like {@link parseMomentLocal}. */
export function floatingMs(now: Date): number {
  return fieldsToMs(
    now.getFullYear(),
    now.getMonth() + 1,
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
  );
}

/** Formats an instant as `YYYY-MM-DDTHH:MM:SSZ`. */
export function formatMomentUtc(instant: Date): string {
  return `${instant.toISOString().slice(0, 19)}Z`;
}

/** Formats `now`'s local wall clock as floating `YYYY-MM-DDTHH:MM:SS`. */
export function formatMomentLocal(now: Date): string {
  return new Date(floatingMs(now)).toISOString().slice(0, 19);
}

/** Whether `now` lies inside the window, both ends inclusive; malformed bounds never match. */
export function momentWindowContains(window: MomentWindow, now: Date): boolean {
  const current = window.timezone === "utc" ? now.getTime() : floatingMs(now);
  const from = parseMomentBound(window.from, window.timezone);
  if (from === undefined || from > current) return false;
  if (window.to === undefined) return true;
  const to = parseMomentBound(window.to, window.timezone);
  return to !== undefined && to >= current;
}

/**
 * Milliseconds from `now` until `window` has ended (just past its inclusive `to`), or `undefined`
 * for an open or malformed end. Hosts use it to hide a shown moment on time with one timer.
 */
export function momentWindowRemainingMs(window: MomentWindow, now: Date): number | undefined {
  if (window.to === undefined) return undefined;
  const to = parseMomentBound(window.to, window.timezone);
  if (to === undefined) return undefined;
  // Local times compare at second resolution (`floatingMs`), UTC instants at milliseconds.
  const end = window.timezone === "utc" ? to + 1 : to + 1000;
  return Math.max(0, end - (window.timezone === "utc" ? now.getTime() : floatingMs(now)));
}

/** `setTimeout` delays above this overflow and fire at once; longer waits re-arm. */
export const MOMENT_MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * The delay for one window-end timer: {@link momentWindowRemainingMs} capped at the `setTimeout`
 * maximum (the host re-evaluates and re-arms when a capped timer fires), or `undefined` when the
 * window has no end to wait for.
 */
export function momentWindowTimerDelayMs(window: MomentWindow, now: Date): number | undefined {
  const remaining = momentWindowRemainingMs(window, now);
  return remaining === undefined ? undefined : Math.min(remaining, MOMENT_MAX_TIMER_DELAY_MS);
}
