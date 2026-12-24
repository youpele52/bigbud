import "../../index.css";

import { ProjectId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { SidebarProvider } from "../ui/sidebar";
import {
  BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
  parseProjectContextDragPayload,
} from "./projectPanel.dnd";
import { SidebarRenderedProjectItem } from "./SidebarRenderedProjectItem";
import type { SidebarRenderedProjectItemProps } from "./SidebarRenderedProjectItem.types";

vi.mock("./SidebarProjectTerminals", () => ({ SidebarProjectTerminals: () => null }));
vi.mock("./SidebarRenderedProjectItem.thread-list", () => ({
  SidebarRenderedProjectItemThreadList: () => null,
}));

const projectId = ProjectId.make("project-harness");

function renderProjectItem(overrides: Partial<SidebarRenderedProjectItemProps> = {}) {
  const props = {
    dragHandleProps: null,
    isManualProjectSorting: false,
    orderedProjectThreadIds: [],
    renderedThreadIds: [],
    project: {
      id: projectId,
      name: "Harness Sync",
      cwd: "/work/harness-sync",
      executionTargetId: "ssh:dev@host",
      expanded: false,
    },
    projectStatus: null,
    renamingProjectId: null,
    renamingProjectTitle: "",
    setRenamingProjectTitle: vi.fn(),
    onProjectRenamingInputMount: vi.fn(),
    hasProjectRenameCommitted: () => false,
    markProjectRenameCommitted: vi.fn(),
    commitProjectRename: vi.fn(async () => {}),
    cancelProjectRename: vi.fn(),
    requestProjectDelete: vi.fn(),
    handleProjectTitlePointerDownCapture: vi.fn(),
    handleProjectTitleClick: vi.fn(),
    handleProjectTitleKeyDown: vi.fn(),
    handleProjectContextMenu: vi.fn(),
    handleNewThread: vi.fn(async () => {}),
    activeThread: null,
    activeDraftThread: null,
    newThreadShortcutLabel: null,
    ...overrides,
  } as unknown as SidebarRenderedProjectItemProps;
  return render(
    <SidebarProvider defaultOpen>
      <ul>
        <SidebarRenderedProjectItem {...props} />
      </ul>
    </SidebarProvider>,
  );
}

function titleButton(container: HTMLElement): HTMLButtonElement {
  const title = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Harness Sync"),
  );
  if (!title) throw new Error("Project title button not found");
  return title;
}

function dispatchDragStart(element: HTMLElement): DataTransfer {
  const dataTransfer = new DataTransfer();
  // Constructed DataTransfer objects do not expose a writable native drag data store.
  Object.defineProperty(dataTransfer, "effectAllowed", { value: "uninitialized", writable: true });
  element.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
  );
  return dataTransfer;
}

function swipeLeft(element: HTMLElement) {
  const at = (type: string, clientX: number) =>
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY: 10,
      }),
    );
  at("pointerdown", 200);
  at("pointermove", 170);
  at("pointerup", 150);
}

afterEach(() => {
  document.body.innerHTML = "";
});

it("drags a project row as identity-only context with a plain-text fallback", async () => {
  const screen = await renderProjectItem();
  const title = titleButton(screen.container);
  expect(title.draggable).toBe(true);
  const dataTransfer = dispatchDragStart(title);
  expect(dataTransfer.effectAllowed).toBe("copy");
  expect(
    parseProjectContextDragPayload(dataTransfer.getData(BIGBUD_PROJECT_CONTEXT_DRAG_MIME)),
  ).toEqual({ projectId, name: "Harness Sync" });
  expect(dataTransfer.getData("text/plain")).toBe("Harness Sync");
  await screen.unmount();
});

it.each([
  [
    "the built-in Chats project",
    { project: { id: "__chats__", name: "Harness Sync", cwd: "", expanded: false } },
  ],
  [
    "a project being renamed",
    { renamingProjectId: projectId, renamingProjectTitle: "Harness Sync" },
  ],
  [
    "a project being deleted",
    {
      project: {
        id: projectId,
        name: "Harness Sync",
        cwd: "/work",
        deletingAt: "2026-12-21T00:00:00.000Z",
        expanded: false,
      },
    },
  ],
] as const)("does not drag %s", async (_label, overrides) => {
  const screen = await renderProjectItem(overrides as Partial<SidebarRenderedProjectItemProps>);
  const title = screen.container.querySelector<HTMLButtonElement>("button.touch-pan-y");
  expect(title).not.toBeNull();
  expect(title!.draggable).toBe(false);
  const dataTransfer = dispatchDragStart(title!);
  expect(dataTransfer.getData(BIGBUD_PROJECT_CONTEXT_DRAG_MIME)).toBe("");
  await screen.unmount();
});

it("keeps the reorder grip on dnd-kit and out of the native context drag", async () => {
  const onPointerDown = vi.fn();
  const screen = await renderProjectItem({
    isManualProjectSorting: true,
    dragHandleProps: {
      attributes: { role: "button", tabIndex: 0 } as never,
      listeners: { onPointerDown } as never,
      setActivatorNodeRef: vi.fn(),
    },
  });
  const grip = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Reorder remote workspace Harness Sync"]',
  );
  expect(grip).not.toBeNull();
  expect(grip!.draggable).toBe(false);
  grip!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  expect(onPointerDown).toHaveBeenCalledOnce();
  const dataTransfer = dispatchDragStart(titleButton(screen.container));
  expect(dataTransfer.getData(BIGBUD_PROJECT_CONTEXT_DRAG_MIME)).not.toBe("");
  expect(onPointerDown).toHaveBeenCalledOnce();
  await screen.unmount();
});

it("still swipes to reveal delete, and a context drag closes the reveal", async () => {
  const requestProjectDelete = vi.fn();
  const screen = await renderProjectItem({ requestProjectDelete });
  const title = titleButton(screen.container);
  const remove = () =>
    screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove remote workspace Harness Sync"]',
    )!;
  expect(remove().getAttribute("aria-hidden")).toBe("true");
  swipeLeft(title);
  await expect.poll(() => remove().getAttribute("aria-hidden")).toBe("false");
  remove().click();
  expect(requestProjectDelete).toHaveBeenCalledWith(projectId);

  swipeLeft(title);
  await expect.poll(() => remove().getAttribute("aria-hidden")).toBe("false");
  dispatchDragStart(title);
  await expect.poll(() => remove().getAttribute("aria-hidden")).toBe("true");
  await screen.unmount();
});
