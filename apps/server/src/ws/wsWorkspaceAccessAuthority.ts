import { randomUUID } from "node:crypto";
import {
  WorkspaceAccessAuthority,
  WorkspaceAccessError,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const header = "x-bigbud-workspace-access";
export const workspaceAccessUnavailable = () =>
  new WorkspaceAccessError({ message: "Workspace access is unavailable for this request." });

/** A per-route proof added only after the actual socket credential was checked. */
export function makeWorkspaceAccessAuthority() {
  const capability = randomUUID();
  const authorizeHeaders = (
    headers: Headers.Headers,
    connection: {
      readonly mode: string;
      readonly remoteClientRouter: boolean;
      readonly authorized: boolean;
      readonly tokenRequired: boolean;
    },
  ) => {
    const clean = Headers.remove(headers, header);
    return connection.authorized &&
      connection.tokenRequired &&
      connection.mode === "desktop" &&
      !connection.remoteClientRouter
      ? Headers.set(clean, header, capability)
      : clean;
  };
  const allowed = (headers: Headers.Headers) =>
    Option.contains(Headers.get(headers, header), capability);
  const layer = Layer.succeed(WorkspaceAccessAuthority, (effect, options) =>
    allowed(options.headers) ? effect : Effect.fail(workspaceAccessUnavailable()),
  );
  return { authorizeHeaders, layer, allowed };
}
