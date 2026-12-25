import { ProjectId, ThreadId } from "@bigbud/contracts";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/rpc/nativeApi", () => ({ ensureNativeApi: vi.fn() }));

import { ensureNativeApi } from "~/rpc/nativeApi";
import { conversationSearchQueryOptions } from "./conversationSearchQuery";

const { signal } = new AbortController();

describe("conversation search query", () => {
  it("requests bounded server pages with the returned cursor", async () => {
    const searchConversationMessages = vi.fn().mockResolvedValue({
      status: "ready",
      projectionSequence: 10,
      hits: [],
      nextCursor: 42,
    });
    vi.mocked(ensureNativeApi).mockReturnValue({
      orchestration: { searchConversationMessages },
    } as unknown as ReturnType<typeof ensureNativeApi>);

    const options = conversationSearchQueryOptions({ query: "DeepSeek", enabled: true });
    expect(options.enabled).toBe(true);
    const first = await options.queryFn!({ pageParam: undefined, signal } as never);
    expect(searchConversationMessages).toHaveBeenCalledWith(
      { query: "DeepSeek", limit: 30 },
      { signal },
    );
    expect(options.getNextPageParam(first, [first], undefined, [undefined])).toBe(42);
    await options.queryFn!({ pageParam: 42, signal } as never);
    expect(searchConversationMessages).toHaveBeenLastCalledWith(
      {
        query: "DeepSeek",
        limit: 30,
        cursor: 42,
      },
      { signal },
    );
    expect(conversationSearchQueryOptions({ query: "ab", enabled: true }).enabled).toBe(false);
    expect(conversationSearchQueryOptions({ query: "😀a", enabled: true }).enabled).toBe(false);
    expect(conversationSearchQueryOptions({ query: "😀ab", enabled: true }).enabled).toBe(true);
    expect(conversationSearchQueryOptions({ query: "İ".repeat(160), enabled: true }).enabled).toBe(
      true,
    );
    expect(conversationSearchQueryOptions({ query: "a".repeat(160), enabled: true }).enabled).toBe(
      true,
    );
    expect(conversationSearchQueryOptions({ query: "a".repeat(161), enabled: true }).enabled).toBe(
      false,
    );
  });

  it("sends the current thread and project and searches the thread at 1–2 characters", async () => {
    const searchConversationMessages = vi
      .fn()
      .mockResolvedValue({ status: "ready", projectionSequence: 1, hits: [] });
    vi.mocked(ensureNativeApi).mockReturnValue({
      orchestration: { searchConversationMessages },
    } as unknown as ReturnType<typeof ensureNativeApi>);
    const context = {
      currentThreadId: ThreadId.make("thread-1"),
      currentProjectId: ProjectId.make("project-1"),
    };
    const options = conversationSearchQueryOptions({ query: "ab", enabled: true, ...context });
    expect(options.enabled).toBe(true);
    expect(options.queryKey).toEqual([
      "conversation-message-search",
      "ab",
      "thread-1",
      "project-1",
    ]);
    await options.queryFn!({ pageParam: undefined, signal } as never);
    expect(searchConversationMessages).toHaveBeenCalledWith(
      { query: "ab", limit: 30, ...context },
      { signal },
    );
    expect(
      conversationSearchQueryOptions({ query: "ab", enabled: true, currentProjectId: null })
        .enabled,
    ).toBe(false);
    expect(conversationSearchQueryOptions({ query: "", enabled: true, ...context }).enabled).toBe(
      false,
    );
  });

  it("aborts the outdated search when the query changes", async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(ensureNativeApi).mockReturnValue({
      orchestration: {
        searchConversationMessages: (_input: unknown, options: { signal: AbortSignal }) => {
          signals.push(options.signal);
          return new Promise(() => {});
        },
      },
    } as unknown as ReturnType<typeof ensureNativeApi>);
    const client = new QueryClient();
    const observer = new InfiniteQueryObserver(
      client,
      conversationSearchQueryOptions({ query: "nee", enabled: true }),
    );
    const unsubscribe = observer.subscribe(() => {});
    observer.setOptions(conversationSearchQueryOptions({ query: "need", enabled: true }));
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(signals.map((entry) => entry.aborted)).toEqual([true, false]);
    unsubscribe();
    client.clear();
  });
});
