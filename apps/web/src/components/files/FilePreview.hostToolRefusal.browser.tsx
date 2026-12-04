/**
 * Regression for 4e45c7cfa7 ("Fixed remote saves on Linux hosts without acl and attr"): in the
 * Files panel preview, a Direct SSH patch save refused `hostToolUnavailable` showed "Save
 * failed", "The file still matches the original version…" and a useless Retry save. Now the
 * save falls back once to the whole-file guarded save; if that is refused too, the message
 * names the workspace and what to install, Check disk stays available and Retry save is off.
 */
import "../../index.css";

import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { mocks, preview } from "./FilePreview.edit.fixtures";

const TARGET = "ssh:host=devbox&user=root&transport=direct-ssh";

async function sha(contents: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(contents));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function patchPreview(relativePath: string, contents: string) {
  return {
    relativePath,
    contents,
    sizeBytes: new TextEncoder().encode(contents).length,
    sha256: await sha(contents),
    truncated: false,
    textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf", lossless: true },
    edit: { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true },
  };
}

const hostToolRefusal = () =>
  Object.assign(
    new Error("The host is missing a tool needed to verify or safely save this file."),
    {
      refusal: "hostToolUnavailable",
      writeDisposition: "terminal",
    },
  );

async function edit(path: string) {
  await render(preview(path, TARGET));
  await page.getByRole("button", { name: "Edit file" }).click();
  await page.getByRole("textbox", { name: path }).click();
  await userEvent.keyboard("{End}!");
}

const statusText = () => document.querySelector('[role="status"]')?.textContent ?? "";

beforeEach(() => {
  mocks.read.mockReset();
  mocks.write.mockReset();
});

it("regression: a hostToolUnavailable patch save falls back to a whole-file save and shows Saved", async () => {
  const path = "host-tool-fallback.txt";
  mocks.read.mockResolvedValue(await patchPreview(path, "hello"));
  mocks.write.mockRejectedValueOnce(hostToolRefusal());
  mocks.write.mockImplementationOnce(async (request: { contents: string }) => {
    mocks.read.mockResolvedValue(await patchPreview(path, request.contents));
    return { relativePath: path, resultSha256: await sha(request.contents) };
  });
  await edit(path);
  await vi.waitFor(() => expect(statusText()).toContain("Saved to host"), { timeout: 8_000 });
  expect(mocks.write).toHaveBeenCalledTimes(2);
  const [patch, whole] = mocks.write.mock.calls.map(([request]) => request);
  expect(patch.patch).toBeDefined();
  expect(whole).toMatchObject({
    executionTargetId: TARGET,
    relativePath: path,
    contents: "hello!",
    expectedSha256: await sha("hello"),
  });
  expect(whole.patch).toBeUndefined();
  expect(whole.operationId).not.toBe(patch.operationId);
  expect(document.body.textContent).not.toContain("still matches the original version");
  expect(document.body.textContent).not.toContain("Save failed");
});

it("regression: a refused fallback names the workspace, keeps Check disk, and offers no Retry save", async () => {
  const path = "host-tool-refused.txt";
  mocks.read.mockResolvedValue(await patchPreview(path, "hello"));
  mocks.write.mockRejectedValueOnce(hostToolRefusal());
  mocks.write.mockRejectedValueOnce(
    Object.assign(new Error("The guarded save did not return a successful receipt."), {
      writeDisposition: "terminal",
    }),
  );
  await edit(path);
  const message = page.getByText(/Install python3 \(or the acl and attr packages\) on .*devbox/);
  await expect.element(message, { timeout: 8_000 }).toBeVisible();
  expect(statusText()).toContain("Save failed");
  await expect.element(page.getByRole("button", { name: "Check disk" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Retry save" })).toBeDisabled();
  expect(document.body.textContent).not.toContain("still matches the original version");
  expect(document.body.textContent).toContain("Nothing was written");
  // Nothing more is sent on its own: a doomed save is never retried automatically.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(mocks.write).toHaveBeenCalledTimes(2);
});

it("regression: only Check disk re-offers Retry save after a permanent refusal", async () => {
  const path = "host-tool-check-disk.txt";
  mocks.read.mockResolvedValue(await patchPreview(path, "hello"));
  mocks.write.mockRejectedValueOnce(hostToolRefusal());
  mocks.write.mockRejectedValueOnce(hostToolRefusal());
  await edit(path);
  const retry = page.getByRole("button", { name: "Retry save" });
  await expect.element(retry, { timeout: 8_000 }).toBeDisabled();
  await page.getByRole("button", { name: "Check disk" }).click();
  await expect.element(page.getByText(/The file is unchanged on disk/)).toBeVisible();
  await expect.element(retry).toBeEnabled();
  expect(document.body.textContent).not.toContain("still matches the original version");
});
