import type { MomentsMode } from "@bigbud/contracts/core/settings.moments";
import { viewerHemisphere } from "@bigbud/shared/moments/local";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useMobileRpcClient } from "../context/MobileRpcContext";
import { subscribeMobileMoments } from "../lib/mobileRpc.moments";
import { MobileMomentsController, mobileMomentHistoryKey } from "./useMobileMoments.logic";

const unavailableStorage = { getItem: () => null, setItem: () => undefined };

/** Storage can be blocked (privacy modes); the moment history then simply starts empty. */
function browserStorage() {
  try {
    return localStorage;
  } catch {
    return unavailableStorage;
  }
}

/**
 * The moment for this mobile empty thread. `eligible` is `useMobileGreeting`'s result being a
 * greeting (empty state, no older history, current freshness, settings and identity known);
 * `mode` is the server's Moments setting (`undefined` until settings load).
 */
export function useMobileMoments(mode: MomentsMode | undefined, eligible: boolean) {
  const { client, wsUrl } = useMobileRpcClient();
  const historyKey = mobileMomentHistoryKey(wsUrl);
  const controller = useMemo(
    () =>
      client && historyKey
        ? new MobileMomentsController({
            subscribe: (listener) => subscribeMobileMoments(client, listener),
            storage: browserStorage(),
            historyKey,
            locale: navigator.language,
            hemisphere: viewerHemisphere(),
          })
        : null,
    [client, historyKey],
  );
  useEffect(() => () => controller?.dispose(), [controller]);
  useEffect(() => controller?.setMode(mode), [controller, mode]);
  useEffect(() => controller?.setEligible(eligible), [controller, eligible]);
  const moment = useSyncExternalStore(
    controller?.subscribe ?? noopSubscribe,
    controller?.current ?? noMoment,
    noMoment,
  );
  return moment;
}

const noopSubscribe = () => () => undefined;
const noMoment = () => null;
