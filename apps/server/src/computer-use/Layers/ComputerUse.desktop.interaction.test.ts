import { ThreadId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { createDesktopTargets } from "./ComputerUse.desktop.interaction.ts";

const THREAD = ThreadId.makeUnsafe("thread-44444444-4444-4444-8444-444444444444");
const WINDOW = { pid: 321, window_id: 9, app_name: "Notes" } as never;

describe("createDesktopTargets", () => {
  it("drops every retained target once the driver generation changes", () => {
    let generation = 0;
    const targets = createDesktopTargets(() => generation);
    targets.set(THREAD, WINDOW);
    expect(targets.get(THREAD)).toBe(WINDOW);

    generation += 1;
    expect(targets.get(THREAD)).toBeUndefined();
    targets.set(THREAD, WINDOW);
    expect(targets.get(THREAD)).toBe(WINDOW);
  });

  it("keeps targets without a generation source", () => {
    const targets = createDesktopTargets();
    targets.set(THREAD, WINDOW);
    expect(targets.get(THREAD)).toBe(WINDOW);
  });
});
