import "../../../index.css";

import type { ServerProvider } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { rememberIsolation } from "../view/ChatView.workspaceIsolation";
import { ProviderStatusBanner } from "./ProviderStatusBanner";
import { useThreadNoticeDismissalStore } from "../../../stores/ui/threadNoticeDismissal.store";

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    provider: "opencode",
    enabled: true,
    installed: true,
    version: "1.17.18",
    status: "warning",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-06T12:00:00.000Z",
    initialProbeComplete: true,
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("ProviderStatusBanner", () => {
  afterEach(() => {
    useThreadNoticeDismissalStore.setState({ dismissed: new Set() });
    document.body.innerHTML = "";
  });
  it("shows active recovery in blue, then a static warning without a severity icon", async () => {
    const status = provider({
      recovery: {
        operationId: "startup-operation",
        generation: 1,
        attempt: 1,
        maxAttempts: 5,
        trigger: "startup",
        status: "retrying",
      },
    });
    const screen = await render(<ProviderStatusBanner status={status} />);
    await expect.element(page.getByRole("status")).toHaveClass("border-l-info-foreground");
    expect(document.querySelector(".animate-spin")).not.toBeNull();
    await screen.rerender(<ProviderStatusBanner status={provider({})} />);
    await expect.element(page.getByRole("alert")).toHaveClass("border-l-warning");
    expect(document.querySelectorAll("svg")).toHaveLength(1); // Dismissal only.
  });
  it("keeps a dismissed condition hidden across navigation and routine probes, but not in a different thread", async () => {
    const status = provider({ message: "Provider warning" });
    const first = await render(<ProviderStatusBanner threadId="thread-one" status={status} />);
    await page.getByLabelText("Dismiss provider status").click();
    await first.unmount();
    const reopened = await render(
      <ProviderStatusBanner threadId="thread-one" status={{ ...status, checkedAt: "new-probe" }} />,
    );
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await reopened.rerender(<ProviderStatusBanner threadId="thread-two" status={status} />);
    await expect.element(page.getByRole("alert")).toBeVisible();
    await reopened.rerender(
      <ProviderStatusBanner threadId="thread-one" status={{ ...status, version: "new-version" }} />,
    );
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps copy changes closed but allows independently scoped providers", async () => {
    const screen = await render(
      <ProviderStatusBanner status={provider({ message: "The first status message" })} />,
    );

    await expect.element(page.getByRole("alert")).toMatchTextContent("The first status message");
    await page.getByLabelText("Dismiss provider status").click();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

    await screen.rerender(
      <ProviderStatusBanner status={provider({ message: "The second status message" })} />,
    );
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await screen.rerender(
      <ProviderStatusBanner
        status={provider({ provider: "codex", message: "Independent provider" })}
      />,
    );
    await expect.element(page.getByRole("alert")).toMatchTextContent("Independent provider");
  });
});

it("hides only the standard login warning on the matching confirmed isolated chat", async () => {
  const id = ThreadId.make("private-chat");
  const status = provider({
    provider: "codex",
    auth: { status: "unauthenticated" },
    status: "error",
  });
  const screen = await render(<ProviderStatusBanner threadId={id} status={status} />);
  try {
    await expect.element(page.getByRole("alert")).toBeVisible();
    rememberIsolation(id, true, "codex", false);
    await expect.element(page.getByRole("alert")).toBeVisible();
    rememberIsolation(id, true, "codex");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await screen.rerender(<ProviderStatusBanner threadId="ordinary" status={status} />);
    await expect.element(page.getByRole("alert")).toBeVisible();
  } finally {
    rememberIsolation(id, false);
    await screen.unmount();
  }
});
