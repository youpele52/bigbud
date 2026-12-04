import { Button } from "../components/ui/button";
import type { StartupRestorationOutcome } from "./-__root.startup-restoration";

export interface StartupRetry {
  pathname: string;
  revision: number;
  runId: number;
  retry: () => void;
}

export function isStartupRetryCurrent(
  failure: StartupRetry | null,
  pathname: string,
  revision: number,
  runId: number,
): boolean {
  return (
    failure !== null &&
    failure.pathname === pathname &&
    failure.revision === revision &&
    failure.runId === runId
  );
}

export async function runStartupRestoration(input: {
  start: () => Promise<StartupRestorationOutcome>;
  isCurrent: () => boolean;
  onFailure: () => void;
}): Promise<void> {
  try {
    if ((await input.start()) !== "unavailable") return;
  } catch {
    // Failed ownership persistence or bootstrap is retryable too.
  }
  if (input.isCurrent()) input.onFailure();
}

export function StartupRetryNotice({ failure }: { failure: StartupRetry | null }) {
  if (!failure) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-4 top-4 z-50 mx-auto flex max-w-lg items-center gap-3 rounded-md border border-amber-500 bg-background p-3 shadow-lg"
    >
      <div className="flex-1 text-sm">
        <p className="font-medium">Unable to load chats</p>
        <p className="text-muted-foreground">
          Your chats and drafts are safe. Check your connection and try again.
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={failure.retry}>
        Retry
      </Button>
    </div>
  );
}
