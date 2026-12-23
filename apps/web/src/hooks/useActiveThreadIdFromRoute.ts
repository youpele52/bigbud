import { useParams } from "@tanstack/react-router";
import { ThreadId } from "@bigbud/contracts";

/** The thread the current route is showing, if any. */
export function useActiveThreadIdFromRoute(): ThreadId | null {
  return useParams({
    strict: false,
    select: (params) =>
      typeof params.threadId === "string" ? ThreadId.make(params.threadId) : null,
  });
}
