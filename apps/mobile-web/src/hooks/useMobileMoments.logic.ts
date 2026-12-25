/**
 * Framework-free moments state for one mobile-web thread view: subscribes to the server pool
 * only while the Moments setting is known and not `off`, picks once each time the empty thread
 * becomes eligible, and hides (without replacing) a pick that a pool update or the end of its
 * window removes.
 * Mobile web has no local triggers and shows only `url` CTAs (CTA matrix).
 */
import type { Moment, MomentHemisphere } from "@bigbud/contracts/moments/feed";
import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import type { MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import { resolveMomentCta, type VisibleMomentCta } from "@bigbud/shared/moments/cta";
import {
  createMomentHistory,
  DEFAULT_MOMENT_HISTORY_KEY,
  type MomentHistoryStorage,
} from "@bigbud/shared/moments/history";
import { filterEligibleMoments } from "@bigbud/shared/moments/filter";
import { pickMoment } from "@bigbud/shared/moments/pick";
import { momentWindowTimerDelayMs } from "@bigbud/shared/moments/time";

/** The last-shown history is per client and per server host. */
export function mobileMomentHistoryKey(wsUrl: string | null): string | null {
  if (!wsUrl) return null;
  try {
    return `${DEFAULT_MOMENT_HISTORY_KEY}:${new URL(wsUrl).host}`;
  } catch {
    return null;
  }
}

/** Only `url` CTAs show on mobile web, and only allowlisted links. */
export function mobileMomentCta(moment: Moment): VisibleMomentCta | undefined {
  return resolveMomentCta(moment.cta, "mobileWeb");
}

export function shouldSubscribeMobileMoments(mode: MomentsMode | undefined): boolean {
  return mode !== undefined && mode !== "off";
}

export interface MobileMomentsControllerOptions {
  readonly subscribe: (listener: (event: MomentsPoolEvent) => void) => () => void;
  readonly storage: MomentHistoryStorage;
  readonly historyKey: string;
  readonly now?: () => Date;
  readonly random?: () => number;
  readonly locale?: string | undefined;
  readonly hemisphere?: MomentHemisphere | undefined;
}

export class MobileMomentsController {
  private pool: readonly Moment[] = [];
  private pickedId: string | null = null;
  private eligible = false;
  private unsubscribe: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly history;
  private snapshot: Moment | null = null;
  private windowTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: MobileMomentsControllerOptions) {
    this.history = createMomentHistory(options.storage, options.historyKey);
  }

  /** Follows the setting: subscribe while it is known and not `off`, otherwise drop the pool. */
  setMode(mode: MomentsMode | undefined): void {
    if (shouldSubscribeMobileMoments(mode)) {
      this.unsubscribe ??= this.options.subscribe((event) => {
        this.pool = event.moments;
        this.update();
      });
      return;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pool = [];
    this.update();
  }

  /** `true` while the empty thread shows its greeting; becoming ineligible forgets the pick. */
  setEligible(eligible: boolean): void {
    if (this.eligible === eligible) return;
    this.eligible = eligible;
    if (!eligible) this.pickedId = null;
    this.update();
  }

  current = (): Moment | null => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.armWindowTimer(null, new Date());
  }

  /** One timer for the shown moment's window end; when it fires, `update()` filters it out. */
  private armWindowTimer(moment: Moment | null, now: Date): void {
    if (this.windowTimer !== null) clearTimeout(this.windowTimer);
    this.windowTimer = null;
    const delay = moment ? momentWindowTimerDelayMs(moment.window, now) : undefined;
    if (delay === undefined) return;
    this.windowTimer = setTimeout(() => {
      this.windowTimer = null;
      this.update();
    }, delay);
  }

  private update(): void {
    const now = (this.options.now ?? (() => new Date()))();
    const eligible = this.eligible
      ? filterEligibleMoments(this.pool, {
          now,
          platform: "mobileWeb",
          locale: this.options.locale,
          hemisphere: this.options.hemisphere,
        })
      : [];
    if (this.eligible && this.pickedId === null && eligible.length > 0) {
      const picked = pickMoment(eligible, {
        random: this.options.random ?? Math.random,
        lastShownId: this.history.lastShownId(),
      });
      if (picked) {
        this.pickedId = picked.id;
        this.history.recordShown(picked.id);
      }
    }
    const next = eligible.find((moment) => moment.id === this.pickedId) ?? null;
    // Re-armed on every update, so a capped timer that fires early waits again.
    this.armWindowTimer(next, now);
    if (next === this.snapshot) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}
