import { BackendInstance } from "../startup/backendInstance.ts";
import { RemoteBackendManagement } from "../remote-backend/Services/RemoteBackendManagement.ts";
import { maintenanceStop } from "@bigbud/shared/maintenance.stop";
import { competingWork } from "./reservation.ts";
import { DeliveryRuntime } from "../delivery/live.ts";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../startup/config.ts";
import { ServerRuntimeStartup } from "../startup/serverRuntimeStartup.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { TerminalManager } from "../terminal/Services/Manager.ts";
import { RemoteAgentUpdateCoordinator } from "../remote-agent/remoteAgentUpdate.coordinator.ts";
import { RuntimeMaintenanceGate } from "../command-admission/RuntimeMaintenanceGate.ts";
import { ToolUpdateGate } from "../command-admission/ToolUpdateGate.ts";
import { CliProxyLifecycle } from "../provider/Services/CliProxy/Lifecycle.ts";
import { resolveDesktopMaintenanceBinary } from "./nativePaths.ts";
import { nativeWorker } from "../delivery/native.ts";
import { maintenanceEvents } from "./events.ts";
import { maintenancePolicy } from "./policy.ts";
import { desktopTransport } from "./desktop.ts";
import { controller } from "./controller.ts";
import { acknowledge } from "./worker.ts";

export const MaintenanceLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (config.mode !== "desktop" || !process.send || !process.connected) return;
    const sql = yield* SqlClient.SqlClient;
    const orchestrationEngine = yield* OrchestrationEngineService;
    const providerService = yield* ProviderService;
    const registry = yield* ProviderRegistry;
    const serverSettings = yield* ServerSettingsService;
    const startup = yield* ServerRuntimeStartup;
    const terminal = yield* TerminalManager;
    const gate = yield* RuntimeMaintenanceGate;
    const toolUpdates = yield* ToolUpdateGate;
    const cliProxy = yield* CliProxyLifecycle;
    const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteAgentUpdateCoordinator));
    const managedBackends = yield* RemoteBackendManagement;
    const writesStopped = maintenanceStop(config.stateDir);
    const desktop = desktopTransport();
    const delivery = yield* DeliveryRuntime;
    const backend = yield* BackendInstance;
    const maintenance = nativeWorker("bigbud-maintenance", resolveDesktopMaintenanceBinary);
    // Installers outlive this worker and this process; its journal is how they are found again.
    const installer = nativeWorker(
      "bigbud-maintenance",
      resolveDesktopMaintenanceBinary,
      join(config.stateDir, "maintenance", "operations"),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = async () => {
      clearTimeout(timer);
      await Effect.runPromise(gate.open);
    };
    const reserve = async () => {
      if (
        writesStopped() ||
        gate.isClosed() ||
        !terminal.listDrainPanes ||
        process.platform === "win32"
      )
        return false;
      await Effect.runPromise(gate.close);
      let held = false;
      try {
        if (gate.inFlight() !== 0) return false;
        const panes = await Effect.runPromise(terminal.listDrainPanes());
        if (panes.length || (await Effect.runPromise(providerService.listSessions())).length)
          return false;
        const active = await Effect.runPromise(competingWork(sql));
        if (active.length || gate.inFlight() !== 0) return false;
        held = true;
        // A quit handshake can lose its caller.
        timer = setTimeout(() => void release(), 30000);
        timer.unref();
        return true;
      } finally {
        if (!held) await release();
      }
    };
    // Do not block listener construction on a startup phase which itself waits for HTTP.
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* startup.awaitCommandReady;
        const close = controller(
          {
            external: new Map(),
            sql,
            providerService,
            registry,
            orchestrationEngine,
            serverSettings,
            remote,
            desktop,
            request: maintenance.request,
            installer: installer.request,
            toolUpdates,
            restartCliProxy: cliProxy.restart,
            policy: maintenancePolicy(sql),
            events: maintenanceEvents(sql, { request: desktop.evidence }, (id) =>
              acknowledge(installer.request, id, { output: true, snapshot: false }),
            ),
            managedBackends,
            writesStopped,
            reserve,
            release,
          },
          delivery,
          backend.assertHeld,
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            clearTimeout(timer);
            maintenance.close();
            installer.close();
            await close().catch(() => undefined);
          }),
        );
        return yield* Effect.never;
      }).pipe(Effect.scoped, Effect.ignoreCause({ log: true })),
    );
  }),
);
