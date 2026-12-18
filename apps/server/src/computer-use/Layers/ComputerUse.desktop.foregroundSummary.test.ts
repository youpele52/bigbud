import { ThreadId } from "@bigbud/contracts";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { CuaDriverShape } from "../Services/CuaDriver.ts";
import { summarizeVisibleDesktop } from "./ComputerUse.desktop.foregroundSummary.ts";
import { executeForegroundDesktopComputerUse } from "./ComputerUse.desktop.testHelpers.ts";

const THREAD_ID = ThreadId.makeUnsafe("thread-44444444-4444-4444-8444-444444444444");

function window(id: number, pid: number, app: string, title: string, extra = {}) {
  return {
    window_id: id,
    pid,
    app_name: app,
    title,
    bounds: { x: 10, y: 20, width: 800, height: 600 },
    layer: 0,
    z_index: 10 - id,
    is_on_screen: true,
    current_space_id: 1,
    on_current_space: true,
    space_ids: [1],
    ...extra,
  };
}

/** A 0.76.3 `list_windows` (`on_screen_only`) payload, per `window_record_json` at the pin. */
const LIST_WINDOWS_0_76_3 = {
  current_space_id: 1,
  windows: [
    window(1, 100, "Notes", "Groceries"),
    window(2, 200, "Calculator", ""),
    window(3, 100, "Notes", "Ideas"),
    window(4, 100, "Notes", "Save", { layer: 8 }), // modal panel: not in 0.38.0 visible_windows
    window(5, 300, "Control Center", "", { kind: "window_sharing_indicator" }),
    window(6, 400, "Mail", "Inbox", { is_on_screen: false, z_index: null }),
    { window_id: 7, pid: 500, title: "malformed" },
  ],
};

/**
 * Source-derived golden: the 0.38.0 `get_accessibility_tree` text layout
 * (`cua-driver-rs-v0.38.0` `platform-macos/src/tools/get_accessibility_tree.rs`)
 * for the same on-screen layer-0 windows, with the app list limited to their
 * owners. Native confirmation of both releases is Phase 6 work.
 */
const GOLDEN_TEXT = [
  "2 app(s) with visible windows, 3 visible window(s)",
  "- Notes (pid 100)",
  "- Calculator (pid 200)",
  "",
  "Windows:",
  '- Notes (pid 100) "Groceries" [window_id: 1]',
  "- Calculator (pid 200) (no title) [window_id: 2]",
  '- Notes (pid 100) "Ideas" [window_id: 3]',
  "→ Call get_window_state(pid, window_id) to inspect a window's UI.",
].join("\n");

describe("summarizeVisibleDesktop", () => {
  it("reproduces the 0.38.0 layout for on-screen layer-0 windows only", () => {
    const summary = summarizeVisibleDesktop(LIST_WINDOWS_0_76_3)!;
    expect(summary.text).toBe(GOLDEN_TEXT);
    expect(summary.details).toEqual({
      apps: [
        { pid: 100, name: "Notes" },
        { pid: 200, name: "Calculator" },
      ],
      windows: [
        { window_id: 1, pid: 100, app_name: "Notes", title: "Groceries" },
        { window_id: 2, pid: 200, app_name: "Calculator", title: "" },
        { window_id: 3, pid: 100, app_name: "Notes", title: "Ideas" },
      ],
    });
  });

  it("never exposes bounds, Space data, off-screen titles or indicator windows", () => {
    const serialized = JSON.stringify(summarizeVisibleDesktop(LIST_WINDOWS_0_76_3));
    for (const hidden of ["bounds", "space", "Inbox", "Save", "Control Center", "malformed"]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("summarizes an empty window list as an empty desktop", () => {
    expect(summarizeVisibleDesktop({ windows: [] })).toEqual({
      text: "0 app(s) with visible windows, 0 visible window(s)",
      details: { apps: [], windows: [] },
    });
  });

  it.each([null, {}, { windows: "x" }, { windows: [{ window_id: 1, pid: 2 }] }])(
    "refuses to summarize an unrecognised payload %j",
    (payload) => {
      expect(summarizeVisibleDesktop(payload)).toBeNull();
    },
  );
});

function recordingDriver(
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  allowedTools?: ReadonlySet<string>,
): CuaDriverShape {
  return {
    ...(allowedTools ? { allowedTools } : {}),
    callTool: (name, args) => {
      calls.push({ name, args });
      return Effect.succeed({
        content: [{ type: "text", text: `${name} text` }],
        structuredContent: name === "list_windows" ? LIST_WINDOWS_0_76_3 : { native: true },
      });
    },
    runDoctor: () => Effect.succeed("ok"),
    resetProxy: Effect.void,
    resetAfterUncertainAction: () => Effect.void,
    withExclusiveAccess: (effect) => effect,
    dispose: Effect.void,
  };
}

describe("foreground get_accessibility_tree by release profile", () => {
  it("serves the candidate profile from list_windows without the removed native tool", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const driver = recordingDriver(
      calls,
      new Set(cuaDriverReleaseProfile("0.76.3").policy.requiredTools),
    );
    const result = await Effect.runPromise(
      executeForegroundDesktopComputerUse(THREAD_ID, driver, {
        action: "get_accessibility_tree",
      }),
    );
    expect(calls.map((call) => call.name)).not.toContain("get_accessibility_tree");
    expect(calls).toContainEqual({
      name: "list_windows",
      args: { on_screen_only: true, session: expect.any(String) },
    });
    expect(result).toMatchObject({
      summary: "Captured the desktop accessibility tree.",
      treeText: GOLDEN_TEXT,
    });
    expect(JSON.parse(result.detailsJson!)).toEqual(
      summarizeVisibleDesktop(LIST_WINDOWS_0_76_3)!.details,
    );
  });

  it.each([
    ["a driver without release profiles", undefined],
    ["the 0.38.0 profile", new Set(cuaDriverReleaseProfile("0.38.0").policy.requiredTools)],
  ])("keeps the native tool for %s", async (_label, allowedTools) => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const result = await Effect.runPromise(
      executeForegroundDesktopComputerUse(THREAD_ID, recordingDriver(calls, allowedTools), {
        action: "get_accessibility_tree",
      }),
    );
    expect(calls).toContainEqual({
      name: "get_accessibility_tree",
      args: { session: expect.any(String) },
    });
    expect(result.treeText).toBe("get_accessibility_tree text");
  });

  it("fails the candidate action on an unrecognised window list", async () => {
    const driver: CuaDriverShape = {
      ...recordingDriver([], new Set(cuaDriverReleaseProfile("0.76.3").policy.requiredTools)),
      callTool: () => Effect.succeed({ content: [], structuredContent: {} }),
    };
    await expect(
      Effect.runPromise(
        executeForegroundDesktopComputerUse(THREAD_ID, driver, {
          action: "get_accessibility_tree",
        }),
      ),
    ).rejects.toThrow("unrecognised window list");
  });
});
