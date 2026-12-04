import {
  formatSshDestination,
  formatSshJumpRoute,
  formatSshTargetName,
  type SshTargetDescriptor,
} from "./SshTargetLine.logic";

interface SshTargetLineProps {
  readonly target: SshTargetDescriptor | null;
  /** One leg of a jump route this prompt is about (`Jump host 1 of 2 · admin@edge`). */
  readonly jumpLeg?: string | null;
}

/**
 * The target every SSH prompt names under its title: the Display name or alias (when it
 * differs from the address), `user@host[:port]` in monospace and the jump route. Never an internal target id.
 */
export function SshTargetLine({ target, jumpLeg = null }: SshTargetLineProps) {
  if (!target && !jumpLeg) return null;
  const destination = target ? formatSshDestination(target) : null;
  const name = target ? formatSshTargetName(target) : null;
  const route = target ? formatSshJumpRoute(target) : null;
  return (
    <div data-testid="ssh-target-line" className="space-y-0.5 text-xs text-muted-foreground">
      {target ? (
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          {name !== destination ? (
            <span className="font-medium text-foreground">{name}</span>
          ) : null}
          <span className="break-all font-mono text-xs">{destination}</span>
          {route ? <span>{route}</span> : null}
        </p>
      ) : null}
      {jumpLeg ? <p className="wrap-break-word">{jumpLeg}</p> : null}
    </div>
  );
}
