import type { RemoteBackendInventorySource } from "./managedBackend.ts";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProviderServiceShape } from "../provider/Services/ProviderService.ts";
import type { ProviderRegistryShape } from "../provider/Services/ProviderRegistry.ts";
import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import type { RemoteAgentUpdateCoordinatorShape } from "../remote-agent/remoteAgentUpdate.coordinator.ts";
import type { DesktopTransport } from "./desktop.ts";
import type { NativeRequest } from "../delivery/native.ts";
import type { maintenancePolicy } from "./policy.ts";
import type { maintenanceEvents } from "./events.ts";
export interface MaintenanceServices {
  sql: SqlClient;
  serverSettings: ServerSettingsShape;
  orchestrationEngine: OrchestrationEngineShape;
  providerService: ProviderServiceShape;
  registry: ProviderRegistryShape;
  managedBackends?: RemoteBackendInventorySource;
  remote: RemoteAgentUpdateCoordinatorShape | undefined;
  writesStopped?: () => boolean;
  reserve: (operationId?: string) => Promise<boolean>;
  release: () => Promise<void>;
}
export interface Owner extends MaintenanceServices {
  desktop: DesktopTransport;
  external: Map<string, import("./inventory.ts").Installation>;
  request: NativeRequest;
  policy: ReturnType<typeof maintenancePolicy>;
  events: ReturnType<typeof maintenanceEvents>;
}
