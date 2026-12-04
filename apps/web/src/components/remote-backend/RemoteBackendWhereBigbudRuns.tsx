/** User-facing answer to "where does bigbud itself run?" for a remote-backend window. */
export const REMOTE_BACKEND_WHERE_BIGBUD_RUNS =
  "Where bigbud runs: on your server (remote backend)";

export function RemoteBackendWhereBigbudRuns({ className = "" }: { readonly className?: string }) {
  return (
    <p className={`text-xs text-muted-foreground ${className}`} data-testid="where-bigbud-runs">
      {REMOTE_BACKEND_WHERE_BIGBUD_RUNS}
    </p>
  );
}
