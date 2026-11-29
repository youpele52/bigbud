import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ensureNativeApi } from "~/rpc/nativeApi";
export interface PanelRepository {
  cwd: string;
  executionTargetId?: string | undefined;
  name: string;
  projectId?: string | undefined;
}

export function repositoryKey(repository: Pick<PanelRepository, "cwd" | "executionTargetId">) {
  return JSON.stringify([repository.executionTargetId ?? "local", repository.cwd]);
}

type Verification = "repository" | "not-repository" | "unavailable";
const MAX_CONCURRENT_CHECKS = 3;
const CHECK_TIMEOUT_MS = 8_000;
let active = 0;
const queue: Array<() => void> = [];
const inFlightByClient = new WeakMap<QueryClient, Map<string, Promise<boolean>>>();

function drainQueue() {
  for (;;) {
    if (active >= MAX_CONCURRENT_CHECKS || queue.length === 0) return;
    queue.shift()?.();
  }
}

function scheduleCheck(
  client: QueryClient,
  key: string,
  cancelled: () => boolean,
  check: () => Promise<boolean>,
) {
  let inFlight = inFlightByClient.get(client);
  if (!inFlight) {
    inFlight = new Map();
    inFlightByClient.set(client, inFlight);
  }
  const checks = inFlight;
  const existing = checks.get(key);
  if (existing) return existing;
  return new Promise<boolean>((resolve, reject) => {
    queue.push(() => {
      if (cancelled()) {
        reject(new Error("Repository check cancelled"));
        return;
      }
      const existingCheck = checks.get(key);
      if (existingCheck) {
        existingCheck.then(resolve, reject);
        return;
      }
      active++;
      const running = Promise.resolve().then(check);
      checks.set(key, running);
      running.then(resolve, reject).finally(() => {
        checks.delete(key);
        active--;
        drainQueue();
      });
    });
    drainQueue();
  });
}

export function useRepositoryVerification(candidates: PanelRepository[], open: boolean) {
  const queryClient = useQueryClient();
  const [results, setResults] = useState<Record<string, Verification>>({});

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setResults({});
    for (const candidate of candidates) {
      const key = repositoryKey(candidate);
      const queryKey = [
        "git",
        "repository-verification",
        candidate.executionTargetId ?? "local",
        candidate.cwd,
      ];
      const cached = queryClient.getQueryState<boolean>(queryKey);
      if (
        cached?.data !== undefined &&
        !cached.isInvalidated &&
        Date.now() - cached.dataUpdatedAt < 60_000
      ) {
        setResults((previous) => ({
          ...previous,
          [key]: cached.data ? "repository" : "not-repository",
        }));
        continue;
      }
      void scheduleCheck(
        queryClient,
        key,
        () => cancelled,
        () =>
          queryClient.fetchQuery({
            queryKey,
            queryFn: async () => {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
              try {
                const result = await ensureNativeApi().git.listBranches(
                  {
                    cwd: candidate.cwd,
                    ...(candidate.executionTargetId
                      ? { executionTargetId: candidate.executionTargetId }
                      : {}),
                    limit: 1,
                  },
                  { signal: controller.signal },
                );
                return result.isRepo;
              } finally {
                clearTimeout(timer);
              }
            },
            staleTime: 60_000,
            retry: false,
          }),
      ).then(
        (isRepo) => {
          if (!cancelled)
            setResults((previous) => ({
              ...previous,
              [key]: isRepo ? "repository" : "not-repository",
            }));
        },
        () => {
          if (!cancelled) setResults((previous) => ({ ...previous, [key]: "unavailable" }));
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [candidates, open, queryClient]);

  return results;
}
