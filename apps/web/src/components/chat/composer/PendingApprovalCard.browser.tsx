import "../../../index.css";
import { ApprovalRequestId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { PendingApproval } from "../../../logic/session";
import { PendingApprovalCard } from "./PendingApprovalCard";

let mounted: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

function makeApproval(overrides: Partial<PendingApproval> = {}): PendingApproval {
  return {
    requestId: ApprovalRequestId.make("card-request"),
    requestKind: "command",
    createdAt: new Date().toISOString(),
    executionIntent: { format: "json", content: '{ "command": "rm -rf build" }' },
    ...overrides,
  };
}

async function renderCard(
  approval: PendingApproval,
  props: { pendingCount?: number; isResponding?: boolean } = {},
) {
  const onRespondToApproval = vi.fn(async () => {});
  mounted = await render(
    <PendingApprovalCard
      approval={approval}
      pendingCount={props.pendingCount ?? 1}
      isResponding={props.isResponding ?? false}
      onRespondToApproval={onRespondToApproval}
    />,
  );
  return onRespondToApproval;
}

it("shows the summary, counter and full requested action as a labelled region", async () => {
  await renderCard(makeApproval(), { pendingCount: 3 });

  const card = page.getByRole("region", { name: "Permission request from the agent" });
  await expect.element(card).toBeVisible();
  await expect.element(page.getByText("Command approval requested", { exact: true })).toBeVisible();
  await expect.element(page.getByText("1 of 3")).toBeVisible();
  await expect.element(page.getByText('{ "command": "rm -rf build" }')).toBeVisible();
  await expect
    .element(page.getByText("Permission needed: Command approval requested"))
    .toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Show full request" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Auto-approv/)).not.toBeInTheDocument();
});

it("expands and collapses a long requested action", async () => {
  const content = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
  await renderCard(makeApproval({ executionIntent: { format: "json", content } }));
  const block = document.querySelector<HTMLElement>("[data-pending-approval-card] pre")!;
  const collapsedHeight = block.clientHeight;
  expect(block.scrollHeight).toBeGreaterThan(collapsedHeight);

  await page.getByRole("button", { name: "Show full request" }).click();
  expect(block.clientHeight).toBeGreaterThan(collapsedHeight);

  await page.getByRole("button", { name: "Show less" }).click();
  expect(block.clientHeight).toBe(collapsedHeight);
});

it("offers the toggle when a long single line overflows a narrow surface", async () => {
  const content = "curl https://example.com/a-long-path ".repeat(20);
  mounted = await render(
    <div style={{ width: 240 }}>
      <PendingApprovalCard
        approval={makeApproval({ executionIntent: { format: "json", content } })}
        pendingCount={1}
        isResponding={false}
        onRespondToApproval={vi.fn(async () => {})}
      />
    </div>,
  );

  await expect.element(page.getByRole("button", { name: "Show full request" })).toBeVisible();
});

it("follows the surface width when deciding whether to offer the toggle", async () => {
  const content = "curl https://example.com/a-long-path ".repeat(12);
  await renderCard(makeApproval({ executionIntent: { format: "json", content } }));
  mounted!.container.style.width = "800px";
  const toggle = page.getByRole("button", { name: "Show full request" });
  await expect.element(toggle).not.toBeInTheDocument();

  mounted!.container.style.width = "200px";
  await expect.element(toggle).toBeVisible();

  mounted!.container.style.width = "800px";
  await expect.element(toggle).not.toBeInTheDocument();
});

it("counts down to the automatic approval and keeps the buttons usable at zero", async () => {
  await renderCard(makeApproval({ autoApproveAfterMs: 1_500 }));

  await expect.element(page.getByText(/Auto-approves in [12]s unless/)).toBeVisible();
  await expect.element(page.getByText("Auto-approving…"), { timeout: 4_000 }).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();
});

it("sends each decision with one click", async () => {
  const onRespond = await renderCard(makeApproval());
  for (const [name, decision] of [
    ["Decline", "decline"],
    ["Cancel turn", "cancel"],
    ["Always allow this session", "acceptForSession"],
    ["Approve once", "accept"],
  ] as const) {
    await page.getByRole("button", { name }).click();
    expect(onRespond).toHaveBeenLastCalledWith("card-request", decision);
  }
});

it("replaces the decision buttons when the next request takes over", async () => {
  const onRespondToApproval = vi.fn(async () => {});
  const card = (requestId: string) => (
    <PendingApprovalCard
      approval={makeApproval({ requestId: ApprovalRequestId.make(requestId) })}
      pendingCount={1}
      isResponding={false}
      onRespondToApproval={onRespondToApproval}
    />
  );
  mounted = await render(card("first"));
  const approve = page.getByRole("button", { name: "Approve once" });
  const firstButton = approve.element() as HTMLButtonElement;
  firstButton.focus();
  expect(document.activeElement).toBe(firstButton);

  await mounted.rerender(card("second"));

  expect(approve.element()).not.toBe(firstButton);
  expect(firstButton.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

it("labels learning-skill patch decisions", async () => {
  await renderCard(
    makeApproval({
      requestId: ApprovalRequestId.make("learning-skill:one"),
      requestKind: "tool",
      sessionApprovalAvailable: false,
    }),
  );

  await expect.element(page.getByRole("button", { name: "Approve patch" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Reject patch" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Cancel turn" })).not.toBeInTheDocument();
});

it("disables every decision while a response is in flight", async () => {
  await renderCard(makeApproval(), { isResponding: true });

  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-pending-approval-card] button"),
  ];
  expect(buttons).toHaveLength(4);
  expect(buttons.every((button) => button.disabled)).toBe(true);
});

it("explains a request that carries no action details", async () => {
  await renderCard({
    requestId: ApprovalRequestId.make("bare"),
    requestKind: "tool",
    createdAt: new Date().toISOString(),
  });

  await expect
    .element(page.getByText("Review and approve this request to let the agent continue."))
    .toBeVisible();
});
