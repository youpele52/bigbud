import * as Context from "effect/Context";
import type { RemoteBackendDeployment as RemoteBackendDeploymentShape } from "../deployment.ts";

/** Laptop-driven deployment of a remote backend graph and its persisted relay profile. */
export class RemoteBackendDeployment extends Context.Service<
  RemoteBackendDeployment,
  Pick<RemoteBackendDeploymentShape, "setupRemoteBackend">
>()("bigbud/remote-backend/RemoteBackendDeployment") {}
