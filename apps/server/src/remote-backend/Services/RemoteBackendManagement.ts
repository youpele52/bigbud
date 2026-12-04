import * as ServiceMap from "effect/ServiceMap";
import type { RemoteBackendManagement as RemoteBackendManagementShape } from "../management.ts";

/** Laptop-side details and stop for deployed remote backends. */
export class RemoteBackendManagement extends ServiceMap.Service<
  RemoteBackendManagement,
  RemoteBackendManagementShape
>()("bigbud/remote-backend/RemoteBackendManagement") {}
