import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { RuntimeMode } from "@bigbud/contracts";
import { afterAll, assert, describe, it } from "@effect/vitest";

import {
  type AcpPermissionDisposition,
  type AcpPermissionPolicyRequest,
  acpPermissionDisposition,
} from "./acpPermissionPolicy.ts";
import {
  acpChangedPathsOfToolCall,
  acpChangedPathsStayInWorkspace,
} from "./acpPermissionPolicy.paths.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "acp-policy-")));
const workspace = NodePath.join(base, "workspace");
const extra = NodePath.join(base, "extra");
const outside = NodePath.join(base, "outside");
for (const dir of [workspace, extra, outside]) NodeFS.mkdirSync(dir);
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const roots = { cwd: workspace, extraRoots: [extra] };

const toolCall = (
  kind: string | undefined,
  paths: ReadonlyArray<string>,
): AcpPermissionPolicyRequest["toolCall"] =>
  ({
    toolCallId: "call-1",
    ...(kind === undefined ? {} : { kind }),
    locations: paths.map((path) => ({ path })),
  }) as AcpPermissionPolicyRequest["toolCall"];

const MODES: ReadonlyArray<RuntimeMode> = ["approval-required", "auto-accept-edits", "full-access"];

const cases: ReadonlyArray<{
  readonly name: string;
  readonly request: AcpPermissionPolicyRequest;
  readonly expected: Readonly<Record<RuntimeMode, AcpPermissionDisposition>>;
}> = [
  {
    name: "edit inside the workspace",
    request: { toolCall: toolCall("edit", ["src/a.ts", NodePath.join(extra, "b.ts")]) },
    expected: { "approval-required": "ask", "auto-accept-edits": "allow", "full-access": "allow" },
  },
  {
    name: "edit outside the workspace",
    request: { toolCall: toolCall("edit", [NodePath.join(outside, "a.ts")]) },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "edit with one path outside",
    request: { toolCall: toolCall("move", ["a.ts", "../outside/a.ts"]) },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "read",
    request: { toolCall: toolCall("read", [NodePath.join(outside, "a.ts")]) },
    expected: {
      "approval-required": "allow",
      "auto-accept-edits": "allow",
      "full-access": "allow",
    },
  },
  {
    name: "execute",
    request: { toolCall: toolCall("execute", []) },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "command subject on a non-execute tool call",
    request: { toolCall: toolCall("edit", ["a.ts"]), subject: { type: "command" } },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "command subject on a read tool call",
    request: { toolCall: toolCall("read", ["a.ts"]), subject: { type: "command" } },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "edit with no paths",
    request: { toolCall: toolCall("edit", []) },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
  {
    name: "tool call with no kind",
    request: { toolCall: toolCall(undefined, ["a.ts"]) },
    expected: { "approval-required": "ask", "auto-accept-edits": "ask", "full-access": "allow" },
  },
];

describe("acpPermissionDisposition", () => {
  for (const { name, request, expected } of cases) {
    for (const mode of MODES) {
      it(`${name} in ${mode} -> ${expected[mode]}`, () => {
        assert.equal(acpPermissionDisposition(mode, request, roots), expected[mode]);
      });
    }
  }

  it("fails closed on an unknown runtime mode", () => {
    const request = { toolCall: toolCall("execute", []) };
    assert.equal(acpPermissionDisposition("other" as RuntimeMode, request, roots), "deny");
  });
});

describe("acpChangedPathsOfToolCall", () => {
  it("collects locations, diff changes and raw-input path keys", () => {
    const paths = acpChangedPathsOfToolCall({
      locations: [{ path: "a.ts" }],
      content: [
        { type: "content", content: { type: "text", text: "x" } },
        { type: "diff", path: "b.ts", oldText: null, newText: "y" },
        {
          type: "diff",
          changes: [
            { operation: "move", oldPath: "c.ts", path: "d.ts" },
            { operation: "delete", path: "e.ts" },
          ],
        },
      ],
      rawInput: { file_path: "f.ts" },
    });
    assert.deepEqual(paths, ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]);
  });

  it("is unknown when any part cannot be read", () => {
    assert.equal(acpChangedPathsOfToolCall({ locations: [{ path: "~/a" }] }), "unknown");
    assert.equal(acpChangedPathsOfToolCall({ content: [{ type: "image" }] }), "unknown");
    assert.equal(
      acpChangedPathsOfToolCall({ content: [{ type: "diff", changes: [{ operation: "x" }] }] }),
      "unknown",
    );
  });
});

describe("acpChangedPathsStayInWorkspace", () => {
  it("rejects unknown and empty changes and missing roots", () => {
    assert.isFalse(acpChangedPathsStayInWorkspace("unknown", roots));
    assert.isFalse(acpChangedPathsStayInWorkspace([], roots));
    assert.isFalse(acpChangedPathsStayInWorkspace(["a.ts"], { cwd: null }));
  });

  it("follows symlinks out of the workspace", () => {
    const link = NodePath.join(workspace, "escape");
    NodeFS.symlinkSync(outside, link);
    assert.isFalse(acpChangedPathsStayInWorkspace(["escape/new.ts"], roots));
    assert.isTrue(acpChangedPathsStayInWorkspace(["new/dir/file.ts"], roots));
  });
});
