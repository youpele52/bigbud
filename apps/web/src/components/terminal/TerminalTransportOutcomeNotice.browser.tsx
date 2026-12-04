import "../../index.css";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TerminalTransportOutcomeNotice } from "./TerminalTransportOutcomeNotice";

const api = vi.hoisted(() => ({ current: null as never }));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => api.current }));

const target = "ssh:fixture?transport=agent";
beforeEach(() => {
  api.current = null as never;
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("terminal transport outcome notice", () => {
  it("labels intentional Direct SSH quietly without retry guidance", async () => {
    await render(
      <TerminalTransportOutcomeNotice
        executionTargetId={target}
        outcome={{ actualTransport: "direct-ssh", attemptedAgent: false }}
      />,
    );
    await expect.element(page.getByText("Direct SSH")).toBeVisible();
    await expect
      .element(
        page.getByText("Terminal connected using Direct SSH; the remote agent did not connect."),
      )
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button")).not.toBeInTheDocument();
  });

  it("retries the existing agent only, deduplicates clicks, and shows sanitized details", async () => {
    let resolve!: (value: unknown) => void;
    const connectRemoteAgent = vi.fn(
      (_input: { requestId: string }) => new Promise((done) => (resolve = done)),
    );
    api.current = { server: { connectRemoteAgent } } as never;
    await render(
      <TerminalTransportOutcomeNotice
        executionTargetId={target}
        outcome={{
          actualTransport: "direct-ssh",
          attemptedAgent: true,
          failureCategory: "host-key",
        }}
      />,
    );
    await page.getByRole("button", { name: "Retry agent connection" }).click();
    await expect.element(page.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    expect(connectRemoteAgent).toHaveBeenCalledOnce();
    expect(connectRemoteAgent.mock.calls[0]?.[0]).toMatchObject({
      executionTargetId: target,
      intent: "retry-existing",
      replace: false,
    });
    expect(connectRemoteAgent.mock.calls[0]?.[0].requestId).toEqual(expect.any(String));
    await page.getByRole("button", { name: "View details" }).click();
    await expect.element(page.getByText(/SSH host identity could not be verified/u)).toBeVisible();
    resolve({});
    await expect
      .element(
        page.getByText(
          "The configured agent connection is ready. This Direct SSH terminal was not changed.",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Retry agent connection" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Direct SSH", { exact: true })).toBeVisible();
  });
});
