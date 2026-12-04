import type { ReactNode } from "react";

import { formatSshDestination, formatSshTargetName } from "../remote/SshTargetLine.logic";
import { useSshTargetDescriptor } from "../remote/SshTargetLine.target";

/** A saved host's name (Display name, else alias, else `user@host`) and its `user@host[:port]`. */
export function useRemoteHostName(
  target: string,
  fallback: string,
): { readonly name: string; readonly destination: string } {
  const descriptor = useSshTargetDescriptor(target, true);
  if (!descriptor) return { name: fallback, destination: fallback };
  return { name: formatSshTargetName(descriptor), destination: formatSshDestination(descriptor) };
}

/** Card heading: the host name, with the address in monospace under it when they differ. */
export function RemoteHostHeading(props: {
  readonly target: string;
  readonly fallback: string;
  /** Wraps the name, e.g. `Install remote backend on ${name}?`. */
  readonly title?: (name: string) => ReactNode;
}) {
  const { name, destination } = useRemoteHostName(props.target, props.fallback);
  return (
    <>
      <p className="text-sm font-medium">{props.title ? props.title(name) : name}</p>
      {name !== destination || props.title ? (
        <p className="break-all font-mono text-xs text-muted-foreground">{destination}</p>
      ) : null}
    </>
  );
}
