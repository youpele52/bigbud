import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GitCommitSummary, GitStatusResult } from "@bigbud/contracts";

const defaultGitStatusResult: GitStatusResult = {
  isRepo: true,
  hasOriginRemote: true,
  isDefaultBranch: false,
  branch: "dev",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: Array.from({ length: 29 }, (_, index) => ({
      path: `file-${index + 1}.ts`,
      insertions: 1,
      deletions: 0,
    })),
    insertions: 29,
    deletions: 0,
  },
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};
let gitStatusResult: GitStatusResult | null = defaultGitStatusResult;
let gitStatusError: Error | null = null;

vi.mock("~/hooks/useResolvedGitWorkspace", () => ({
  useResolvedGitWorkspace: () => ({
    cwd: "/repo/project",
    executionTargetId: undefined,
  }),
}));

vi.mock("~/lib/gitReactQuery", () => ({
  gitStatusQueryOptions: vi.fn(() => ({ queryKey: ["git", "status"] })),
  gitWorkingTreeDiffQueryOptions: vi.fn(() => ({ queryKey: ["git", "working-tree-diff"] })),
  gitListCommitsInfiniteQueryOptions: vi.fn(() => ({ queryKey: ["git", "commits"] })),
  gitCommitDetailsQueryOptions: vi.fn(() => ({ queryKey: ["git", "commit-details"] })),
}));

vi.mock("@tanstack/react-query", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-query")>("@tanstack/react-query");

  return {
    ...actual,
    useInfiniteQuery: vi.fn((options: { queryKey?: string[] }) => {
      const scope = options.queryKey?.[1];

      if (scope === "commits") {
        return {
          data: {
            pages: [
              {
                commits: [
                  {
                    sha: "abc123",
                    shortSha: "abc123",
                    subject: "Commit subject",
                    authors: [{ name: "Youpele Michael", email: "mjayjesus@gmail.com" }],
                    authoredAt: "2026-06-08T00:00:00.000Z",
                    isPushed: false,
                    tags: [],
                  },
                ],
                nextCursor: null,
              },
            ],
            pageParams: [0],
          },
          hasNextPage: false,
          isFetchingNextPage: false,
          isLoading: false,
          error: null,
          fetchNextPage: vi.fn(),
        };
      }

      return {
        data: null,
        hasNextPage: false,
        isFetchingNextPage: false,
        isLoading: false,
        error: null,
        fetchNextPage: vi.fn(),
      };
    }),
    useQuery: vi.fn((options: { queryKey?: string[] }) => {
      const scope = options.queryKey?.[1];

      if (scope === "status") {
        return { data: gitStatusResult, isLoading: false, error: gitStatusError };
      }

      if (scope === "working-tree-diff") {
        return { data: { diff: "" }, isLoading: false, error: null };
      }

      if (scope === "commit-details") {
        return {
          data: {
            commit: {
              sha: "abc123",
              shortSha: "abc123",
              subject: "Commit subject",
              authors: [{ name: "Youpele Michael", email: "mjayjesus@gmail.com" }],
              authoredAt: "2026-06-08T00:00:00.000Z",
              tags: [],
              body: "Commit body",
              parents: [],
              files: [],
              diff: "",
            },
          },
          isLoading: false,
          error: null,
        };
      }

      return { data: null, isLoading: false, error: null };
    }),
  };
});

vi.mock("./GitPatchViewer", () => ({
  GitPatchViewer: () => <div data-testid="git-patch-viewer" />,
}));

vi.mock("./GitPanelRepositoryPicker", () => ({
  GitPanelRepositoryPicker: () => <span>Repository picker</span>,
  repositoryKey: ({ cwd }: { cwd: string }) => cwd,
}));

vi.mock("./GitPanelSyncControl", () => ({
  GitPanelSyncControl: () => <span>Up to date</span>,
}));

import { GitPanelContent } from "./GitPanel";
import { GitPanelHistory } from "./GitPanelHistory";

describe("GitPanelContent", () => {
  const localStorageMock = {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  };

  vi.stubGlobal("localStorage", localStorageMock);

  afterEach(() => {
    vi.clearAllMocks();
    gitStatusResult = defaultGitStatusResult;
    gitStatusError = null;
  });

  it("renders status text, matching file count, and toggle labels", () => {
    const markup = renderToStaticMarkup(<GitPanelContent activeThreadId={null} />);

    expect(markup).toContain("Up to date");
    expect(markup).toContain("Changes (29)");
    expect(markup).not.toContain("29 changed files");
    expect(markup).toContain("Scroll for more changed files");
    expect(markup).toContain('aria-label="Changes"');
    expect(markup).toContain('aria-label="History"');
    expect(markup).toContain('draggable="false"');
  });

  it("shows the quiet empty state for a folder that is not a git repository", () => {
    gitStatusResult = { ...defaultGitStatusResult, isRepo: false };

    const markup = renderToStaticMarkup(<GitPanelContent activeThreadId={null} />);

    expect(markup).toContain('data-testid="git-panel-not-repo"');
    expect(markup).toContain("This folder isn&#x27;t a git repository.");
    expect(markup).toContain("<svg");
    expect(markup).toContain("text-xs text-muted-foreground/70");
    expect(markup).not.toContain("text-destructive");
    expect(markup).not.toContain("Failed to load Git state");
    expect(markup).not.toContain("Up to date");
    expect(markup).not.toContain('aria-label="Changes"');
  });

  it("shows the Git status request error", () => {
    gitStatusResult = null;
    gitStatusError = new Error("Remote Git transport disconnected.");

    const markup = renderToStaticMarkup(<GitPanelContent activeThreadId={null} />);

    expect(markup).toContain("Failed to load Git state");
    expect(markup).toContain("Remote Git transport disconnected.");
  });

  it("keeps cached Git status visible after a background refresh error", () => {
    gitStatusError = new Error("Remote Git refresh disconnected.");

    const markup = renderToStaticMarkup(<GitPanelContent activeThreadId={null} />);

    expect(markup).toContain("dev");
    expect(markup).toContain("Changes (29)");
    expect(markup).not.toContain("29 changed files");
    expect(markup).toContain("Git status refresh failed: Remote Git refresh disconnected.");
    expect(markup).not.toContain("Failed to load Git state:");
  });

  it("renders history rows with author, relative time, and not-pushed state", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-08T00:02:00.000Z"));

    const history: GitCommitSummary[] = [
      {
        sha: "abc123",
        shortSha: "abc123",
        subject: "Commit subject",
        authors: [
          { name: "Youpele Michael", email: "mjayjesus@gmail.com" },
          { name: "Cursor", email: "cursoragent@cursor.com" },
        ],
        authoredAt: "2026-06-08T00:00:00.000Z",
        isPushed: false,
        tags: ["v0.1.642-beta-2", "latest"],
      },
    ];

    const markup = renderToStaticMarkup(
      <GitPanelHistory
        workspaceRoot="/repo/project"
        commitDetails={null}
        detailError={null}
        hasMoreHistory={true}
        history={history}
        historyError={null}
        isLoadingDetails={false}
        isLoadingHistory={false}
        isLoadingMoreHistory={false}
        onLoadMoreHistory={() => Promise.resolve()}
        onSelectCommit={() => undefined}
        selectedCommitSha="abc123"
        selectedCommitSummary={history[0] ?? null}
      />,
    );

    expect(markup).toContain("Youpele Michael, Cursor");
    expect(markup).toContain("• 2m");
    expect(markup).toContain(">YM<");
    expect(markup).toContain(">CU<");
    expect(markup).toContain("v0.1.642-beta-2");
    expect(markup).toContain("latest");
    expect(markup).toContain('aria-label="Not pushed"');
    expect(markup).toContain("Scroll for older history");

    vi.useRealTimers();
  });

  it("renders selected commit tags in the detail panel", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-08T00:02:00.000Z"));

    const history: GitCommitSummary[] = [
      {
        sha: "abc123",
        shortSha: "abc123",
        subject: "Commit subject",
        authors: [{ name: "Youpele Michael", email: "mjayjesus@gmail.com" }],
        authoredAt: "2026-06-08T00:00:00.000Z",
        isPushed: true,
        tags: ["v0.1.642-beta-2", "stable"],
      },
    ];

    const markup = renderToStaticMarkup(
      <GitPanelHistory
        workspaceRoot="/repo/project"
        commitDetails={{
          sha: "abc123",
          shortSha: "abc123",
          subject: "Commit subject",
          authors: [{ name: "Youpele Michael", email: "mjayjesus@gmail.com" }],
          authoredAt: "2026-06-08T00:00:00.000Z",
          tags: ["v0.1.642-beta-2", "stable"],
          body: "",
          parents: [],
          files: [],
        }}
        detailError={null}
        hasMoreHistory={false}
        history={history}
        historyError={null}
        isLoadingDetails={false}
        isLoadingHistory={false}
        isLoadingMoreHistory={false}
        onLoadMoreHistory={() => Promise.resolve()}
        onSelectCommit={() => undefined}
        selectedCommitSha="abc123"
        selectedCommitSummary={history[0] ?? null}
      />,
    );

    expect(markup).toContain("v0.1.642-beta-2");
    expect(markup).toContain("stable");
    expect(markup).toContain("abc123 by Youpele Michael, 2m");

    vi.useRealTimers();
  });

  it("shows the history loader only while the empty history query is pending", () => {
    const markup = renderToStaticMarkup(
      <GitPanelHistory
        workspaceRoot="/repo/project"
        commitDetails={null}
        detailError={null}
        hasMoreHistory={false}
        history={[]}
        historyError={null}
        isLoadingDetails={false}
        isLoadingHistory={true}
        isLoadingMoreHistory={false}
        onLoadMoreHistory={() => Promise.resolve()}
        onSelectCommit={() => undefined}
        selectedCommitSha={null}
        selectedCommitSummary={null}
      />,
    );

    expect(markup).toContain("Loading commit history...");
    expect(markup).not.toContain("No commits yet.");
  });

  it("shows the resolved empty state even if an obsolete detail request is pending", () => {
    const markup = renderToStaticMarkup(
      <GitPanelHistory
        workspaceRoot="/repo/project"
        commitDetails={null}
        detailError={null}
        hasMoreHistory={false}
        history={[]}
        historyError={null}
        isLoadingDetails={true}
        isLoadingHistory={false}
        isLoadingMoreHistory={false}
        onLoadMoreHistory={() => Promise.resolve()}
        onSelectCommit={() => undefined}
        selectedCommitSha={null}
        selectedCommitSummary={null}
      />,
    );

    expect(markup).toContain("No commits yet.");
    expect(markup).not.toContain("Loading commit...");
  });

  it("keeps history visible while the selected commit details load", () => {
    const history: GitCommitSummary[] = [
      {
        sha: "abc123",
        shortSha: "abc123",
        subject: "Visible history commit",
        authors: [{ name: "Youpele Michael", email: "mjayjesus@gmail.com" }],
        authoredAt: "2026-06-08T00:00:00.000Z",
        isPushed: true,
        tags: [],
      },
    ];
    const markup = renderToStaticMarkup(
      <GitPanelHistory
        workspaceRoot="/repo/project"
        commitDetails={null}
        detailError={null}
        hasMoreHistory={false}
        history={history}
        historyError={null}
        isLoadingDetails={true}
        isLoadingHistory={false}
        isLoadingMoreHistory={false}
        onLoadMoreHistory={() => Promise.resolve()}
        onSelectCommit={() => undefined}
        selectedCommitSha="abc123"
        selectedCommitSummary={history[0] ?? null}
      />,
    );

    expect(markup).toContain("Visible history commit");
    expect(markup).toContain("Loading commit...");
    expect(markup).not.toContain("Loading commit history...");
  });
});
