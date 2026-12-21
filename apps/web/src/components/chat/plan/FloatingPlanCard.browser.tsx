import "../../../index.css";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { FloatingPlanCard } from "./FloatingPlanCard";

vi.mock("~/rpc/nativeApi", () => ({ ensureNativeApi: () => ({}), readNativeApi: () => undefined }));

const command = `python3 ${"x".repeat(500)}`;
function card(status: "pending" | "completed" | "inProgress", task = command) {
  return (
    <div style={{ width: 280 }}>
      <FloatingPlanCard
        activePlan={{
          createdAt: "2026-11-21T00:00:00.000Z",
          turnId: null,
          steps: [
            { step: "Ship it", status: "completed" },
            { step: task, status },
          ],
        }}
        activeProposedPlan={null}
        label="Tasks"
        markdownCwd={undefined}
        workspaceRoot={undefined}
        timestampFormat="locale"
        onClose={() => undefined}
      />
    </div>
  );
}

it("wraps long tokens and expands only clipped steps across status changes", async () => {
  const screen = await render(card("pending"));
  const text = screen.getByText(command).element();
  const line = parseFloat(getComputedStyle(text).lineHeight);
  const checkWidth = () => {
    for (
      let node: Element | null = text;
      node && node !== document.body;
      node = node.parentElement
    ) {
      expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth + 1);
    }
  };
  expect(text.clientHeight).toBeCloseTo(2 * line, 0);
  expect(getComputedStyle(text).webkitLineClamp).toBe("2");
  checkWidth();
  await screen.getByRole("button", { name: "See more" }).click();
  await screen.rerender(card("completed"));
  await expect.poll(() => text.parentElement?.clientHeight).toBe(text.scrollHeight);
  expect(text.clientHeight).toBeGreaterThan(3 * line);
  expect(text.clientHeight).toBe(text.scrollHeight);
  checkWidth();
  const less = screen.getByRole("button", { name: "See less" });
  expect(getComputedStyle(less.element()).textDecorationLine).toBe("none");
  expect(less.element().getBoundingClientRect().left).toBe(text.getBoundingClientRect().left);
  await less.click();
  await expect.poll(() => text.clientHeight).toBeCloseTo(2 * line, 0);
});

it("remeasures at the three-line boundary when status changes without resizing the box", async () => {
  const task = "x".repeat(57);
  const fixture = (status: "pending" | "inProgress" | "completed") => (
    <div data-clamp-test>
      {/* Make the typography change deterministic regardless of installed fonts. */}
      <style>{`
        [data-clamp-test] p[id] { font: 12px/20px monospace; width: 20ch; }
        [data-clamp-test] p[id].font-medium { letter-spacing: 0.2ch; }
      `}</style>
      {card(status, task)}
    </div>
  );
  const screen = await render(fixture("pending"));
  const text = screen.getByText(task, { exact: true }).element();
  const more = screen.getByRole("button", { name: "See more" });
  expect(text.clientHeight).toBe(60);
  expect(more.query()).toBeNull();
  await screen.rerender(fixture("inProgress"));
  expect(text.clientHeight).toBe(40);
  expect(text.scrollHeight).toBeGreaterThan(60);
  expect(more.query()).not.toBeNull();
  await screen.rerender(fixture("completed"));
  expect(more.query()).toBeNull();
});

it("remeasures on resize and keeps long steps independently expandable", async () => {
  const task = "x".repeat(61);
  const fixture = (width: number) => (
    <div data-resize-test>
      <style>{`[data-resize-test] p[id] { font: 12px/20px monospace; width: ${width}ch; }`}</style>
      {card("pending", task)}
      {card("completed", command)}
    </div>
  );
  const screen = await render(fixture(21));
  const text = screen.getByText(task, { exact: true }).element();
  const other = screen.getByText(command).element();
  expect(text.clientHeight).toBe(60);
  await screen.rerender(fixture(20));
  await expect.poll(() => text.clientHeight).toBe(40);
  await screen.getByRole("button", { name: "See more" }).first().click();
  expect(text.clientHeight).toBe(80);
  expect(other.clientHeight).toBe(40);
  // Freeze the transition so the natural finish cannot mask a stale pixel height.
  const wrapper = text.parentElement!;
  const [expansion] = wrapper.getAnimations();
  expansion?.pause();
  await screen.rerender(fixture(21));
  await expect.poll(() => wrapper.clientHeight).toBe(60);
  await expect.poll(() => wrapper.getAnimations().length).toBe(0);
  await expect.poll(() => screen.getByRole("button", { name: "See less" }).query()).toBeNull();
  expect(text.clientHeight).toBe(60);
});
