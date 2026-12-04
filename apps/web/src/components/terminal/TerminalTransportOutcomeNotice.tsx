import { useEffect, useRef, useState } from "react";
import type { TerminalTransportOutcome } from "@bigbud/contracts/workspace/terminal.ts";
import { readNativeApi } from "../../rpc/nativeApi";
import { Button } from "../ui/button";

const FAILURE_DETAILS = {
  authentication:
    "The SSH host requires valid credentials. Authenticate with the host, then retry.",
  "host-key":
    "SSH host identity could not be verified. Verify the fingerprint with the host administrator before retrying.",
  network: "The configured agent could not be reached over SSH. Check network access and retry.",
  "agent-unavailable":
    "No configured, ready agent runtime was available. No agent was installed or restarted.",
} as const;

/** A successful Direct SSH shell is quiet unless the optional agent was actually attempted. */
export function TerminalTransportOutcomeNotice({
  executionTargetId,
  outcome,
}: {
  readonly executionTargetId: string;
  readonly outcome: TerminalTransportOutcome;
}) {
  const [busy, setBusy] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failureCategory, setFailureCategory] = useState(outcome.failureCategory);
  const busyRef = useRef(false);
  const actionRevision = useRef(0);
  useEffect(() => {
    actionRevision.current += 1;
    busyRef.current = false;
    setBusy(false);
    setDetailOpen(false);
    setMessage(null);
    setFailureCategory(outcome.failureCategory);
  }, [executionTargetId, outcome]);
  const directSsh = outcome.actualTransport === "direct-ssh";
  const fallback = directSsh && outcome.attemptedAgent;
  if (!directSsh) return null;

  const retry = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const revision = ++actionRevision.current;
    setBusy(true);
    setMessage(null);
    try {
      const api = readNativeApi();
      if (!api) throw new Error("Agent connection service is unavailable.");
      await api.server.connectRemoteAgent({
        executionTargetId,
        requestId: crypto.randomUUID(),
        intent: "retry-existing",
        replace: false,
      });
      if (revision === actionRevision.current) {
        setFailureCategory(undefined);
        setMessage(
          "The configured agent connection is ready. This Direct SSH terminal was not changed.",
        );
      }
    } catch (error) {
      if (revision !== actionRevision.current) return;
      const category = (error as { failureCategory?: unknown }).failureCategory;
      if (
        category === "authentication" ||
        category === "host-key" ||
        category === "network" ||
        category === "agent-unavailable"
      ) {
        setFailureCategory(category);
        setMessage("The configured agent connection could not be established.");
      } else
        setMessage("The configured agent connection could not be established. Try again later.");
    } finally {
      if (revision === actionRevision.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <section className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
      <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">
        Direct SSH
      </span>
      {fallback && failureCategory ? (
        <>
          <span role="status" className="text-amber-600">
            Terminal connected using Direct SSH; the remote agent did not connect.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void retry()}
          >
            {busy ? "Retrying…" : "Retry agent connection"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={detailOpen}
            onClick={() => setDetailOpen((open) => !open)}
          >
            View details
          </Button>
          {failureCategory ? (
            <span className="text-muted-foreground">
              {detailOpen ? FAILURE_DETAILS[failureCategory] : null}
            </span>
          ) : null}
        </>
      ) : null}
      {message ? (
        <span role="status" className="text-muted-foreground">
          {message}
        </span>
      ) : null}
    </section>
  );
}
