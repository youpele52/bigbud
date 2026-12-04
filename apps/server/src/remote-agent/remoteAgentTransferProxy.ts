import { ServiceMap } from "effect";

import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import type { RemoteAgentHello } from "./remoteAgentProtocol.ts";

export interface DedicatedRemoteAgentTransferProxy {
  readonly connection: RemoteAgentConnection;
  readonly hello: RemoteAgentHello;
  readonly close: () => Promise<void>;
}

export interface RemoteAgentTransferProxyShape {
  readonly openDedicated: (executionTargetId: string) => Promise<DedicatedRemoteAgentTransferProxy>;
}

export class RemoteAgentTransferProxy extends ServiceMap.Service<
  RemoteAgentTransferProxy,
  RemoteAgentTransferProxyShape
>()("bigbud/remote-agent/RemoteAgentTransferProxy") {}
