/**
 * Shared fixture conformance guard: every argument bigbud sends to the Driver
 * must be a declared property of that tool's `inputSchema` for the release
 * under test (unknown arguments are refused with `invalid_arguments`), and
 * every required property must be present. Numeric ranges are not checked.
 */
import * as FS from "node:fs";

import { ThreadId, type ComputerUseAction } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect } from "vitest";

import type { CuaDriverShape } from "../Services/CuaDriver.ts";

export interface ToolSchema {
  readonly inputSchema: {
    readonly properties?: Record<string, unknown>;
    readonly required?: string[];
  };
}
/** Static live-schema fixture for one release (`scripts/fixtures/cua-driver/<version>/`). */
export function loadLiveSchemas(version: "0.38.0" | "0.76.3"): Record<string, ToolSchema> {
  return (
    JSON.parse(
      FS.readFileSync(
        new URL(
          `../../../../../scripts/fixtures/cua-driver/${version}/live-schema.darwin.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { readonly tools: Record<string, ToolSchema> }
  ).tools;
}

export const THREAD_ID = ThreadId.makeUnsafe("thread-33333333-3333-4333-8333-333333333333");
const WINDOW = {
  pid: 321,
  window_id: 9,
  app_name: "Notes",
  title: "Notes",
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  layer: 0,
  is_on_screen: true,
  on_current_space: true,
  z_index: 1,
};

export type RecordedCall = { name: string; args: Record<string, unknown> };

export function recordingDriver(
  calls: RecordedCall[],
  allowedTools?: ReadonlySet<string>,
): CuaDriverShape {
  return {
    ...(allowedTools ? { allowedTools } : {}),
    callTool: (name, args) => {
      calls.push({ name, args });
      const structuredContent =
        name === "list_windows"
          ? { windows: [WINDOW] }
          : name === "list_apps"
            ? { apps: [{ name: "Notes", pid: 321, running: true }] }
            : name === "launch_app"
              ? { pid: 321, windows: [WINDOW] }
              : { effect: "confirmed", route: "accessibility" };
      return Effect.succeed({
        content: [
          { type: "image", data: "aW1n", mimeType: "image/png" },
          { type: "text", text: "ok" },
        ],
        structuredContent,
      });
    },
    runDoctor: () => Effect.succeed("ok"),
    resetProxy: Effect.void,
    resetAfterUncertainAction: () => Effect.void,
    withExclusiveAccess: (effect) => effect,
    dispose: Effect.void,
  };
}

export const ACTIONS: ReadonlyArray<ComputerUseAction> = [
  { action: "capture" },
  { action: "get_page_info" },
  { action: "list_windows" },
  { action: "list_apps" },
  { action: "check_permissions" },
  { action: "check_permissions", prompt: true },
  { action: "get_accessibility_tree" },
  { action: "launch_app", name: "Notes" },
  { action: "focus_app", name: "Notes" },
  { action: "focus_app", pid: 321 },
  { action: "click", x: 10, y: 20 },
  { action: "click", x: 10, y: 20, button: "right" },
  { action: "drag", startX: 1, startY: 2, endX: 30, endY: 40 },
  { action: "scroll", deltaY: 240 },
  { action: "scroll", deltaX: -120 },
  { action: "type", text: "hello" },
  { action: "key", key: "Enter" },
  { action: "key", key: "cmd+shift+s" },
  { action: "wait", durationMs: 1, captureAfter: true },
  { action: "doctor" },
] as ComputerUseAction[];

/** Every argument key declared, every required key present, for each recorded call. */
export function assertDeclaredArguments(
  schemas: Record<string, ToolSchema>,
  calls: ReadonlyArray<RecordedCall>,
): void {
  for (const { name, args } of calls) {
    const schema = schemas[name]?.inputSchema;
    expect(schema, `tool ${name} is in the release profile`).toBeDefined();
    const properties = Object.keys(schema?.properties ?? {});
    for (const key of Object.keys(args)) {
      expect(properties, `${name}.${key} is declared`).toContain(key);
    }
    for (const required of schema?.required ?? []) {
      expect(Object.keys(args), `${name} sends required ${required}`).toContain(required);
    }
  }
}
