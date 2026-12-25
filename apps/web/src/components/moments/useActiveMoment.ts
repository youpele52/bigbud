/**
 * The moment shown on an eligible desktop new chat. Mount only while the home view is eligible
 * (greeting shown, not the side chat): it merges the server pool with local triggers, filters,
 * then picks once, after the server pool has arrived (or cannot arrive). The pick stays while
 * mounted; a pool update or the end of its window hides it with no replacement until
 * the next mount.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";
import { filterEligibleMoments } from "@bigbud/shared/moments/filter";
import { pickMoment } from "@bigbud/shared/moments/pick";
import { momentWindowTimerDelayMs } from "@bigbud/shared/moments/time";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  desktopFilterContext,
  desktopMomentHistory,
  readLocalMoments,
  recordMomentVersionSeen,
} from "./momentsClient";
import { retainMomentsPool, useMomentsPoolStore } from "./momentsPool.store";

export interface UseActiveMomentOptions {
  /** `false` while the Moments setting is `off`: no subscription, no moment. */
  readonly enabled: boolean;
  readonly random?: () => number;
}

export function useActiveMoment({
  enabled,
  random = Math.random,
}: UseActiveMomentOptions): Moment | null {
  const pool = useMomentsPoolStore((state) => state.moments);
  const received = useMomentsPoolStore((state) => state.received);
  const [history] = useState(desktopMomentHistory);
  const [now, setNow] = useState(() => new Date());
  // Read before a pick records the version, so the first chat after an update gets its moment.
  const [localMoments] = useState(() => readLocalMoments(now));
  const [pickedId, setPickedId] = useState<string | null>(null);
  // Survives StrictMode's repeated effects, so one mount picks (and records) exactly once.
  const pickedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    return retainMomentsPool();
  }, [enabled]);

  const eligible = useMemo(
    () =>
      enabled ? filterEligibleMoments([...pool, ...localMoments], desktopFilterContext(now)) : [],
    [enabled, localMoments, now, pool],
  );

  useEffect(() => {
    if (!received || pickedRef.current !== null || eligible.length === 0) return;
    const picked = pickMoment(eligible, { random, lastShownId: history.lastShownId() });
    if (!picked) return;
    pickedRef.current = picked.id;
    history.recordShown(picked.id);
    // Only a chat that actually picked has given the update moment its chance.
    recordMomentVersionSeen();
    setPickedId(picked.id);
  }, [eligible, history, random, received]);

  const moment =
    pickedId === null ? null : (eligible.find((entry) => entry.id === pickedId) ?? null);

  // One timer for the shown moment's window end; advancing `now` then filters it out, or re-arms
  // (via the `now` dependency) when a capped timer fired before the end.
  useEffect(() => {
    if (!moment) return;
    const delay = momentWindowTimerDelayMs(moment.window, new Date());
    if (delay === undefined) return;
    const timer = setTimeout(() => setNow(new Date()), delay);
    return () => clearTimeout(timer);
  }, [moment, now]);

  return moment;
}
