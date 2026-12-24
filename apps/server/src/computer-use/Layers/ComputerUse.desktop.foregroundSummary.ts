import { Effect } from "effect";

import type { CuaDriverShape } from "../Services/CuaDriver.ts";
import { ComputerUseError } from "../Services/ComputerUse.ts";
import {
  callDesktopTool,
  stringify,
  type DesktopToolResult,
} from "./ComputerUse.desktop.results.ts";

/**
 * Driver tool behind the public foreground `get_accessibility_tree` action.
 * A profile that does not allow the native tool (0.76.3, policy v2) gets a
 * summary rebuilt from `list_windows` instead.
 */
export function driverAllowsNativeAccessibilityTree(driver: CuaDriverShape): boolean {
  return driver.allowedTools?.has("get_accessibility_tree") ?? true;
}

interface VisibleWindow {
  readonly window_id: number;
  readonly pid: number;
  readonly app_name: string;
  readonly title: string;
}

/**
 * 0.38.0 `get_accessibility_tree` listed `visible_windows()`: on-screen,
 * layer-0 windows in WindowServer order (`platform-macos/src/tools/
 * get_accessibility_tree.rs`, `windows.rs:82-93` at `cua-driver-rs-v0.38.0`).
 * 0.76.3 `list_windows` with `on_screen_only` uses the same enumeration plus
 * modal panels and sharing indicators, so those are dropped here, as is
 * anything off-screen or malformed. Array order is kept. `null` when the
 * payload is not a recognisable window list (no `windows` array, or records
 * none of which carry `layer` and `is_on_screen`), so a changed shape is
 * reported instead of being summarised as an empty desktop.
 */
function visibleWindows(structuredContent: unknown): VisibleWindow[] | null {
  if (!structuredContent || typeof structuredContent !== "object") return null;
  const windows = (structuredContent as Record<string, unknown>).windows;
  if (!Array.isArray(windows)) return null;
  const recognised = windows.some(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof (entry as Record<string, unknown>).layer === "number" &&
      typeof (entry as Record<string, unknown>).is_on_screen === "boolean",
  );
  if (windows.length > 0 && !recognised) return null;
  return windows.flatMap((entry): VisibleWindow[] => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    if (
      record.layer !== 0 ||
      record.is_on_screen !== true ||
      record.kind !== undefined ||
      typeof record.window_id !== "number" ||
      record.window_id <= 0 ||
      typeof record.pid !== "number" ||
      record.pid <= 0 ||
      typeof record.app_name !== "string" ||
      typeof record.title !== "string"
    ) {
      return [];
    }
    return [
      {
        window_id: record.window_id,
        pid: record.pid,
        app_name: record.app_name,
        title: record.title,
      },
    ];
  });
}

/**
 * The 0.38.0 text and structured layout, limited to what visible windows
 * show: owning apps come from those windows (no bundle IDs, no windowless
 * or installed apps), and no bounds, screenshots or extra titles are added.
 */
export function summarizeVisibleDesktop(structuredContent: unknown): {
  readonly text: string;
  readonly details: { readonly apps: unknown[]; readonly windows: VisibleWindow[] };
} | null {
  const windows = visibleWindows(structuredContent);
  if (!windows) return null;
  const apps = new Map<number, string>();
  for (const window of windows) if (!apps.has(window.pid)) apps.set(window.pid, window.app_name);
  const lines = [`${apps.size} app(s) with visible windows, ${windows.length} visible window(s)`];
  for (const [pid, name] of apps) lines.push(`- ${name} (pid ${pid})`);
  if (windows.length > 0) {
    lines.push("", "Windows:");
    for (const window of windows) {
      const title = window.title === "" ? "(no title)" : `"${window.title}"`;
      lines.push(
        `- ${window.app_name} (pid ${window.pid}) ${title} [window_id: ${window.window_id}]`,
      );
    }
    lines.push("→ Call get_window_state(pid, window_id) to inspect a window's UI.");
  }
  return {
    text: lines.join("\n"),
    details: { apps: [...apps].map(([pid, name]) => ({ pid, name })), windows },
  };
}

export function foregroundDesktopSummary(
  driver: CuaDriverShape,
): Effect.Effect<DesktopToolResult, ComputerUseError> {
  if (driverAllowsNativeAccessibilityTree(driver)) {
    return callDesktopTool(driver, "get_accessibility_tree", {});
  }
  return callDesktopTool(driver, "list_windows", { on_screen_only: true }).pipe(
    Effect.flatMap((result) => {
      const summary = summarizeVisibleDesktop(result.structuredContent);
      if (!summary) {
        return Effect.fail(
          new ComputerUseError({
            message: "The desktop driver returned an unrecognised window list.",
          }),
        );
      }
      const output: { text: string; detailsJson?: string } = { text: summary.text };
      const detailsJson = stringify(summary.details);
      if (detailsJson) output.detailsJson = detailsJson;
      return Effect.succeed(output);
    }),
  );
}
