import { USAGE_REFRESH_MS } from "./UsageSummary.polling";

/** One timer and one in-flight request for all visible Usage surfaces. */
export function createSubscriptionRefreshCoordinator<A>(read: () => Promise<A>) {
  let viewers = 0;
  let openings = 0;
  let started = false;
  let obsolete = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextDue = 0;
  let pending: Promise<A> | undefined;

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (!viewers || pending) return;
    const delay = nextDue - Date.now();
    if (delay <= 0) {
      void refresh().catch(() => undefined);
    } else {
      timer = setTimeout(schedule, delay);
    }
  }

  function refresh() {
    if (pending) return pending;
    nextDue = Date.now() + USAGE_REFRESH_MS;
    clearTimeout(timer);
    timer = undefined;
    pending = Promise.resolve()
      .then(() => {
        started = true;
        return read();
      })
      .finally(() => {
        pending = undefined;
        started = false;
        const replace = obsolete && openings > 0;
        obsolete = false;
        if (replace) void refresh().catch(() => undefined);
        else schedule();
      });
    return pending;
  }

  return {
    refresh,
    watch(mode: "poll" | "once" = "poll") {
      openings++;
      if (mode === "poll") viewers++;
      void refresh().catch(() => undefined);
      return () => {
        if (mode === "poll") viewers--;
        openings--;
        // A later opening must not rely on a read from a closed visibility epoch.
        if (!openings && started) obsolete = true;
        schedule();
      };
    },
  };
}
