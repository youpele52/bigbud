import "../../index.css";

import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks: { read: Mock; listeners: Array<() => void> } = vi.hoisted(() => ({
  read: vi.fn(),
  listeners: [],
}));
vi.mock("../../rpc/nativeApi", () => {
  const api = {
    projects: {
      readFilePreview: mocks.read,
      writeFile: vi.fn(),
      onDirectoryChange: (_input: unknown, listener: () => void) => {
        mocks.listeners.push(listener);
        return () => {};
      },
    },
  };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});
vi.mock("../../rpc/serverState", () => ({ useServerConfig: () => ({}) }));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));

import { FilePreview } from "./FilePreview";
import { TooltipProvider } from "../ui/tooltip";

const hash = "a".repeat(64);
const result = (contents: string, extra: Record<string, unknown> = {}) => ({
  contents,
  truncated: false,
  sizeBytes: contents.length,
  sha256: hash,
  edit: { mode: "guarded", maxBytes: 512 * 1024 },
  textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
  ...extra,
});

function harness(relativePath: string, targetLine?: number) {
  return (
    <TooltipProvider>
      <div style={{ width: 480, height: 280 }}>
        <FilePreview
          cwd="/workspace"
          relativePath={relativePath}
          targetLine={targetLine}
          canNavigateBack={false}
          canNavigateForward={false}
          onNavigateBack={() => {}}
          onNavigateForward={() => {}}
        />
      </div>
    </TooltipProvider>
  );
}

afterEach(() => {
  mocks.listeners.length = 0;
});

describe("Large file preview (E4b review)", () => {
  it("caps a 20 MB single-line file to one bounded row with a truncation marker", async () => {
    const contents = "ab".repeat(10 * 1024 * 1024);
    mocks.read.mockReset().mockResolvedValue(result(contents));
    const started = performance.now();
    const mounted = await render(harness("minified.js"));
    try {
      await vi.waitFor(() =>
        expect(document.querySelector("[data-line-truncated]")?.textContent).toContain(
          "line truncated",
        ),
      );
      const view = document.querySelector("[data-file-preview-large]")!;
      expect(view.textContent!.length).toBeLessThan(40 * 1024);
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await mounted.unmount();
    }
  });

  it("jumps to a line past the scroll-height cap through the view's scale", async () => {
    const lines = 1_200_000; // 24M px of lines: scaled into the 15M px cap.
    const contents = Array.from({ length: lines }, (_, index) => `row ${index + 1}`).join("\n");
    mocks.read.mockReset().mockResolvedValue(result(contents));
    const mounted = await render(harness("huge.log", 900_000));
    try {
      await vi.waitFor(() => expect(page.getByText("row 900000", { exact: true })).toBeVisible(), {
        timeout: 10_000,
      });
    } finally {
      await mounted.unmount();
    }
  });

  it("shows why only the start of a changing file is shown", async () => {
    const copy =
      "This file kept changing while it was being read, so only its start is shown, read only. Reload to try again.";
    mocks.read.mockReset().mockResolvedValue(
      result("first log line\nsecond", {
        truncated: true,
        sizeBytes: 50 * 1024 * 1024,
        edit: { mode: "readOnly", maxBytes: 0, reason: "fileChanging" },
      }),
    );
    const mounted = await render(harness("app.log"));
    try {
      await expect.element(page.getByText("first log line")).toBeVisible();
      await expect.element(page.getByText(copy)).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });
});

describe("Preview reads: superseded, coalesced and large-file refresh (E4b review)", () => {
  it("aborts a superseded preview read when another file opens", async () => {
    const signals: AbortSignal[] = [];
    mocks.read.mockReset().mockImplementation(
      (_input: unknown, options?: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          signals.push(options!.signal!);
          if (signals.length > 1) resolve(result("second file\n"));
        }),
    );
    const mounted = await render(harness("first.txt"));
    try {
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      await mounted.rerender(harness("second.txt"));
      await expect.element(page.getByText("second file")).toBeVisible();
      expect(signals[0]!.aborted).toBe(true);
      expect(signals[1]!.aborted).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it("joins refreshes during a read into one more read, not one per change", async () => {
    let release: (() => void) | undefined;
    mocks.read.mockReset().mockResolvedValueOnce(result("v1\n"));
    const mounted = await render(harness("notes.txt"));
    try {
      await expect.element(page.getByText("v1")).toBeVisible();
      mocks.read.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve(result("v2\n")))),
      );
      mocks.listeners[0]!();
      await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2), { timeout: 2_000 });
      for (let change = 0; change < 3; change += 1) {
        mocks.listeners[0]!();
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(mocks.read).toHaveBeenCalledTimes(2);
      mocks.read.mockResolvedValue(result("v3\n"));
      release!();
      await expect.element(page.getByText("v3")).toBeVisible();
      expect(mocks.read).toHaveBeenCalledTimes(3);
    } finally {
      await mounted.unmount();
    }
  });

  it("flags a large file changed on disk instead of re-reading it, and reloads on request", async () => {
    mocks.read.mockReset().mockResolvedValue(result("big start\n", { sizeBytes: 6 * 1024 * 1024 }));
    const mounted = await render(harness("big.txt"));
    try {
      await expect.element(page.getByText("big start")).toBeVisible();
      mocks.listeners[0]!();
      await expect.element(page.getByText("This file changed on disk.")).toBeVisible();
      expect(mocks.read).toHaveBeenCalledTimes(1);
      await page.getByRole("button", { name: "Reload" }).click();
      await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
      await expect.element(page.getByText("This file changed on disk.")).not.toBeInTheDocument();
    } finally {
      await mounted.unmount();
    }
  });
});
