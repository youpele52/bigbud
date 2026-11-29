import "../../index.css";
import type { GitStatusResult } from "@bigbud/contracts";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const openFile = vi.hoisted(() => vi.fn());
vi.mock("~/stores/files/filesPanel.open", () => ({ openRootFileInFilesPanel: openFile }));
vi.mock("./GitPatchViewer", () => ({ GitPatchViewer: () => null }));
vi.mock("./GitPanelSplitView", () => ({
  GitPanelSplitView: ({ sidebar }: { sidebar: React.ReactNode }) => <div>{sidebar}</div>,
}));
import { GitPanelChanges } from "./GitPanelChanges";

const status: GitStatusResult = {
  isRepo: true,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: "main",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [{ path: "src/file.ts", insertions: 1, deletions: 0 }],
    insertions: 1,
    deletions: 0,
  },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

it.each([
  { target: "ssh:other", allow: false },
  { target: "local", allow: false },
  { target: "ssh:current", allow: true },
])(
  "guards drag payload and opens the selected target: $target $allow",
  async ({ target, allow }) => {
    openFile.mockClear();
    const screen = await render(
      <GitPanelChanges
        allowFileDrag={allow}
        diffError={null}
        diffPatch=""
        gitStatus={status}
        isLoadingDiff={false}
        onSelectFile={vi.fn()}
        selectedFilePath={null}
        workspaceRoot="/repo"
        executionTargetId={target}
      />,
    );
    const row = screen.getByRole("button", { name: /file.ts/ }).element();
    expect(row.getAttribute("draggable")).toBe(String(allow));
    const data = new DataTransfer();
    // Constructed DataTransfer objects do not expose a writable native drag data store.
    Object.defineProperty(data, "effectAllowed", { value: "uninitialized", writable: true });
    const event = new DragEvent("dragstart", {
      bubbles: true,
      cancelable: true,
      dataTransfer: data,
    });
    row.dispatchEvent(event);
    expect(data.getData("text/plain")).toBe(allow ? "/repo/src/file.ts" : "");
    expect(data.effectAllowed).toBe(allow ? "copy" : "uninitialized");
    expect(event.defaultPrevented).toBe(!allow);
    await screen.getByText("file.ts").click();
    expect(openFile).toHaveBeenCalledWith("/repo", "src/file.ts", target);
    await screen.unmount();
  },
);

it.each([
  { root: "/", expected: "/src/file.ts", draggable: true },
  { root: "/other/repo", expected: "/other/repo/src/file.ts", draggable: true },
  { root: "C:\\repo", expected: "C:\\repo/src/file.ts", draggable: true },
  { root: "relative/repo", expected: "", draggable: false },
])("only emits absolute paths for $root", async ({ root, expected, draggable }) => {
  const screen = await render(
    <GitPanelChanges
      allowFileDrag
      diffError={null}
      diffPatch=""
      gitStatus={status}
      isLoadingDiff={false}
      onSelectFile={vi.fn()}
      selectedFilePath={null}
      workspaceRoot={root}
    />,
  );
  const row = screen.getByRole("button", { name: /file.ts/ }).element();
  const data = new DataTransfer();
  row.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }),
  );
  expect(row.getAttribute("draggable")).toBe(String(draggable));
  expect(data.getData("text/plain")).toBe(expected);
  await screen.unmount();
});

it("opens an unspecified local target explicitly as local", async () => {
  openFile.mockClear();
  const screen = await render(
    <GitPanelChanges
      allowFileDrag={false}
      diffError={null}
      diffPatch=""
      gitStatus={status}
      isLoadingDiff={false}
      onSelectFile={vi.fn()}
      selectedFilePath={null}
      workspaceRoot="/repo"
    />,
  );
  await screen.getByText("file.ts").click();
  expect(openFile).toHaveBeenCalledWith("/repo", "src/file.ts", "local");
});
