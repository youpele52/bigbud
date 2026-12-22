import { EventId } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { deriveWorkLogEntries } from "~/logic/session/worklog.logic";
import { SimpleWorkEntryRow } from "./MessagesTimeline.workEntry";

const open = vi.hoisted(() => vi.fn());
vi.mock("../common/chatFileTargets", () => ({ openChatFileTarget: open }));

it("opens only the named failed test in the original workspace and execution target", async () => {
  const command = "bun run vitest run --reporter json src/parser.test.ts";
  const [entry] = deriveWorkLogEntries(
    [
      {
        id: EventId.make("cmd"),
        kind: "tool.completed",
        tone: "tool",
        turnId: null,
        summary: "Run command",
        createdAt: "2026-12-22T00:00:00Z",
        payload: {
          itemType: "command_execution",
          status: "failed",
          detail: `/bin/zsh -lc '${command}'`,
          testSummary: {
            passed: 1,
            failed: 1,
            skipped: 2,
            failureLocation: {
              line: 42,
              binding: "b40fb2b3b3309b4aa8644912707cb3931434dc949aa09d5277599115351d12e7",
            },
          },
        },
      },
    ],
    undefined,
  );
  const row = (root: string, target: string) => (
    <SimpleWorkEntryRow workEntry={entry!} workspaceRoot={root} executionTargetId={target} />
  );
  const mounted = await render(row("/sandbox/project", "local"));
  const link = page.getByRole("button", { name: "Open failed test: src/parser.test.ts:42" });
  await expect.element(link).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await link.click();
  expect(open).toHaveBeenCalledExactlyOnceWith(
    "/sandbox/project/src/parser.test.ts:42",
    "/sandbox/project",
    "file",
    "local",
  );
  for (const [root, target] of [
    ["/other", "local"],
    ["/sandbox/project", "ssh:other"],
  ] as const) {
    await mounted.rerender(row(root, target));
    await expect.element(link).not.toBeInTheDocument();
    await expect.element(page.getByText("Tests: 1 passed · 1 failed · 2 skipped")).toBeVisible();
  }
});
