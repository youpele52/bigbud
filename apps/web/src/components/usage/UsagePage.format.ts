import { useMemo } from "react";

import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import type { TimestampFormat } from "@bigbud/contracts/settings";
import { deviceTimeZone } from "@bigbud/shared/clock";

import { formatHumanReadableDate, resolveHour12 } from "~/utils/timestamp/timestamp.utils";

function formatCompactNumber(value: number) {
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function formatSharePercent(share: number) {
  if (share > 0 && share < 0.001) return "<0.1%";
  return `${(share * 100).toFixed(1)}%`;
}

function useBucketAxisLabel(range: ServerUsageRange, timestampFormat: TimestampFormat) {
  const hour12 = range === "24h" ? resolveHour12(timestampFormat) : undefined;
  const timeZone = deviceTimeZone();
  return useMemo(() => {
    const options: Intl.DateTimeFormatOptions =
      range === "24h"
        ? { hour: "numeric", hour12 }
        : range === "all"
          ? { month: "short", year: "2-digit" }
          : { month: "short", day: "numeric" };
    const formatter = new Intl.DateTimeFormat(undefined, { ...options, timeZone });
    return (value: string) => formatter.format(new Date(value));
  }, [range, hour12, timeZone]);
}

function formatBucketTooltipLabel(
  value: string,
  range: ServerUsageRange,
  timestampFormat: TimestampFormat,
) {
  return formatHumanReadableDate(
    value,
    range === "all" ? "month-year" : range === "24h" ? "date-time" : "date",
    timestampFormat,
  );
}

function usageBucketUnit(range: ServerUsageRange) {
  return range === "24h" ? "hour" : range === "all" ? "month" : "day";
}

export {
  formatBucketTooltipLabel,
  useBucketAxisLabel,
  formatCompactNumber,
  formatSharePercent,
  usageBucketUnit,
};
