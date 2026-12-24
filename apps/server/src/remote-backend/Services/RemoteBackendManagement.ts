import * as Context from "effect/Context";
import type { RemoteBackendManagement as RemoteBackendManagementShape } from "../management.ts";

/** Laptop-side details and stop for deployed remote backends. */
export class RemoteBackendManagement extends Context.Service<
  RemoteBackendManagement,
  RemoteBackendManagementShape
>()("bigbud/remote-backend/RemoteBackendManagement") {}
