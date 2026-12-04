import "../../index.css";

import { beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { mocks, preview } from "./FilePreview.edit.fixtures";

const TARGET = "ssh:host=devbox&user=root&transport=direct-ssh";
const RAW = "ssh: connect to host devbox port 22: Connection refused";

function sshError(message: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), {
    ...extra,
    ssh: { reason: "failed", details: { raw: RAW } },
  });
}

async function guardedPreview(contents: string) {
  const bytes = new TextEncoder().encode(contents);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return {
    contents,
    sizeBytes: bytes.length,
    sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
    truncated: false,
    edit: { mode: "guarded", maxBytes: 512 * 1024 },
  };
}

beforeEach(() => {
  mocks.read.mockReset();
  mocks.write.mockReset();
});

it("shows a failed read's SSH output under a collapsed Details", async () => {
  mocks.read.mockRejectedValue(sshError("The SSH connection failed."));
  await render(preview("ssh-read-failure.txt", TARGET));
  await expect.element(page.getByText("The SSH connection failed.")).toBeVisible();
  const disclosure = page.getByTestId("ssh-error-details");
  expect((disclosure.element() as HTMLDetailsElement).open).toBe(false);
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(page.getByText(RAW)).toBeVisible();
});

it("shows a failed save's SSH output with the retained-draft message", async () => {
  const path = "ssh-save-failure.txt";
  mocks.read.mockResolvedValue(await guardedPreview("small"));
  mocks.write.mockImplementationOnce(async () => {
    // The host stays unreachable: the verifying read-back fails too, so the save message stays.
    mocks.read.mockRejectedValue(new Error("Fixture read-back unavailable"));
    throw sshError("The SSH connection failed.", { writeDisposition: "terminal" });
  });
  await render(preview(path, TARGET));
  await page.getByRole("button", { name: "Edit file" }).click();
  await page.getByRole("textbox", { name: path }).click();
  await userEvent.keyboard("{End}!");
  await expect.element(page.getByText(/Draft retained; verify the file/)).toBeVisible();
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(page.getByText(RAW)).toBeVisible();
});
