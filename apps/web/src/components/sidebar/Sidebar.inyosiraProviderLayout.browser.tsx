import "~/index.css";
import { ProjectId, ThreadId } from "@bigbud/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { SidebarThreadSummary } from "../../models/types/app.types";
import type { SharedProjectItemProps } from "./Sidebar.types";
import { SidebarInyosiraSection } from "./Sidebar.inyosiraSection";
import { useInyosiraStore } from "../../stores/inyosira/inyosira.store";

const fixtures = vi.hoisted(() => ({
  threads: {} as Record<string, SidebarThreadSummary>,
  terminalProviderIds: new Set<string>(),
}));

vi.mock("../../stores/main", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/main")>()),
  useStore: (selector: (state: { sidebarThreadsById: object; projects: unknown[] }) => unknown) =>
    selector({ sidebarThreadsById: fixtures.threads, projects: [] }),
  useSidebarThreadSummaryById: (id: string) => fixtures.threads[id],
}));
vi.mock("../../stores/ui", () => ({ useUiStateStore: () => undefined }));
vi.mock("../../rpc/serverState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../rpc/serverState")>()),
  useServerKeybindings: () => [],
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => undefined }));
vi.mock("../../stores/ui/search.store", () => ({
  useSearchStore: (selector: (state: { toggleSearchOpen: () => void }) => unknown) =>
    selector({ toggleSearchOpen: vi.fn() }),
}));
vi.mock("../../stores/terminal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/terminal")>()),
  useTerminalStateStore: () => [],
  selectThreadTerminalState: vi.fn(),
  selectThreadSurfacePanes: () => [],
}));
vi.mock("./SidebarThreadTerminalProviderIcon", () => ({
  SidebarThreadTerminalProviderIcon: ({ threadId }: { threadId: string }) =>
    fixtures.terminalProviderIds.has(threadId) ? (
      <span data-slot="thread-terminal-provider-icon" className="inline-flex shrink-0">
        <svg className="size-3" />
      </span>
    ) : null,
}));
vi.mock("./Sidebar.inyosira.catalog", () => ({
  useInyosiraCatalog: () => ({ pages: useInyosiraStore.getState().pages, loadMore: vi.fn() }),
}));
vi.mock("./Sidebar.inyosira.actions", () => ({ moveThreadsToState: vi.fn() }));
vi.mock("./SidebarProjectTerminals", () => ({ SidebarProjectTerminals: () => null }));
vi.mock("./Sidebar.inyosiraStatus", () => ({ InyosiraStatus: () => null }));

const shared = {
  routeThreadId: ThreadId.makeUnsafe("first"),
  selectedThreadIds: new Set<ThreadId>(),
  favoriteThreadIds: new Set<ThreadId>(),
  threadJumpLabelById: new Map(),
  prByThreadId: new Map(),
  handleThreadClick: vi.fn(),
} as unknown as SharedProjectItemProps;

function makeThread(id: string): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    projectId: ProjectId.makeUnsafe("project"),
    title: `Thread ${id}`,
    interactionMode: "default",
    session: {
      provider: "codex",
      status: "ready",
      orchestrationStatus: "idle",
      createdAt: "2026-10-30T00:00:00.000Z",
      updatedAt: "2026-10-30T00:00:00.000Z",
    },
    createdAt: "2026-10-30T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    latestTurn: null,
    branch: null,
    worktreePath: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    organization: { state: "present", revision: 1, changedAt: null, snooze: null },
  };
}

beforeEach(() => {
  fixtures.threads = Object.fromEntries(
    ["first", "second", "needs-you", "later", "done"].map((id) => [id, makeThread(id)]),
  );
  for (const [id, state] of [
    ["needs-you", "needs-you"],
    ["later", "later"],
    ["done", "done"],
  ] as const) {
    fixtures.threads[id] = {
      ...fixtures.threads[id]!,
      organization: { state, revision: 1, changedAt: null, snooze: null },
    };
  }
  fixtures.terminalProviderIds = new Set();
  useInyosiraStore.setState({ collapsedStates: [], expandedThreadLists: [] });
});
afterEach(() => {
  useInyosiraStore.setState({ collapsedStates: [], expandedThreadLists: [] });
});

it("keeps Inyosira location geometry row-local across provider combinations", async () => {
  const renderSection = () =>
    render(
      <div style={{ width: 280 }}>
        <SidebarInyosiraSection shared={shared} />
      </div>,
    );
  const screen = await renderSection();
  const ids = ["first", "second", "needs-you", "later", "done"];
  const titleLeft = (id: string) =>
    screen.getByText(`Thread ${id}`, { exact: true }).element().getBoundingClientRect().left;
  const locationLeft = (id: string) =>
    screen
      .getByTestId(`thread-row-${id}`)
      .element()
      .querySelector(".text-muted-foreground\\/70 > :first-child")!
      .getBoundingClientRect().left;
  const rowOffset = (id: string) =>
    titleLeft(id) - screen.getByTestId(`thread-row-${id}`).element().getBoundingClientRect().left;
  const assertDoneGeometry = () => {
    const doneOffset = rowOffset("done");
    for (const id of ids) {
      expect(rowOffset(id)).toBeCloseTo(doneOffset, 1);
      expect(locationLeft(id)).toBe(titleLeft(id));
    }
  };

  assertDoneGeometry();
  const initialOffsets = new Map(ids.map((id) => [id, rowOffset(id)]));

  // The two-icon row gets its own pair width; neighboring rows retain one-icon geometry.
  fixtures.terminalProviderIds = new Set(["second"]);
  await screen.rerender(
    <div key="mixed" style={{ width: 280 }}>
      <SidebarInyosiraSection shared={shared} />
    </div>,
  );
  const doneOffset = rowOffset("done");
  for (const id of ids) {
    expect(locationLeft(id)).toBe(titleLeft(id));
    if (id === "second") {
      expect(rowOffset(id)).toBeCloseTo(doneOffset + 18, 1);
    } else {
      expect(rowOffset(id)).toBeCloseTo(doneOffset, 1);
      expect(rowOffset(id)).toBeCloseTo(initialOffsets.get(id)!, 1);
    }
  }

  // Providerless rows retain the same title/location alignment as Done.
  for (const id of ids) {
    fixtures.threads[id] = { ...fixtures.threads[id]!, session: null };
  }
  fixtures.terminalProviderIds = new Set();
  await screen.rerender(
    <div key="providerless" style={{ width: 280 }}>
      <SidebarInyosiraSection shared={shared} />
    </div>,
  );
  assertDoneGeometry();
});
