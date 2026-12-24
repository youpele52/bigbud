import type { MonitorSnapshot } from "@bigbud/contracts/system-monitor/types";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { formatClock } from "~/utils/timestamp/timestamp.utils";
import { ResourceHostExtras } from "./ResourceHostExtras";

vi.mock("~/hooks/useTimestampFormat", () => ({ useTimestampFormat: () => "12-hour" }));

describe("ResourceHostExtras", () => {
  it("shows Rust's optional host values and explicit unavailable states", () => {
    const snapshot = {
      bootTimeSeconds: { value: 1_700_000_000, status: "ready", sampledAtMs: 1 },
      kernelVersion: "Darwin 25",
      cpuBrand: "Example CPU",
      cpuFrequencyMhz: { value: 3200, status: "ready", sampledAtMs: 1 },
      loadAverageOne: { value: 1.25, status: "ready", sampledAtMs: 1 },
      loadAverageFive: { value: 0, status: "unsupported", sampledAtMs: 1 },
      loadAverageFifteen: { value: 0, status: "unsupported", sampledAtMs: 1 },
    } as MonitorSnapshot;
    const markup = renderToStaticMarkup(<ResourceHostExtras snapshot={snapshot} />);
    expect(markup).toContain(formatClock(1_700_000_000_000, "12-hour", "date-time"));
    expect(markup).toContain("Darwin 25");
    expect(markup).toContain("Example CPU");
    expect(markup).toContain("3200.00 MHz");
    expect(markup).toContain("1.25 / unsupported / unsupported");
    expect(markup).toContain("Physical cores: unavailable");
  });
});
