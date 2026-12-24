import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TerminalRemoteHosts } from "../terminal/Layers/Manager.remoteHosts.ts";
import { applyTerminalQuitPolicy } from "../terminal/Layers/Manager.quitPolicy.ts";
import {
  hostE2eEnabled,
  hostProcesses,
  quitIntent,
  runEffect,
  until,
} from "../terminal-host/localTerminalHost.e2e.testUtils.ts";
import { realLocalTerminalHostController } from "../terminal-host/localTerminalHost.parity.testUtils.ts";
import {
  LOCAL_TERMINAL_HOST_REQUIRED_CAPABILITIES,
  LOCAL_TERMINAL_HOST_TARGET_ID,
} from "../terminal-host/localTerminalHost.paths.ts";
import { assertSecureLocalTerminalHostSocket } from "../terminal-host/localTerminalHost.probe.ts";
import { makeLocalTerminalHostRegistry } from "../terminal-host/localTerminalHost.registry.ts";
import { makeShortTerminalHostRoot } from "../terminal-host/localTerminalHost.testUtils.ts";
import { makeLocalTerminalHostTransportFactory } from "../terminal-host/localTerminalHost.transport.ts";
import { RemoteAgentConnectionPool } from "./remoteAgentConnectionPool.ts";
import { RemoteAgentPtyClient } from "./remoteAgentPtyClient.create.ts";
import { remoteAgentPtyHostWide } from "./remoteAgentPtyClient.hostWide.ts";
import { RemoteAgentWorkspaceClient } from "./remoteAgentWorkspaceClient.ts";

// Two real proxy connections to one disposable supervisor. Only transport setup is local;
// shutdown uses the remote client and production manager, never an actual SSH host.
it.skipIf(!hostE2eEnabled)(
  "automatic remote quit leaves a second client's managed shell interactive",
  async () => {
    const root = await makeShortTerminalHostRoot();
    const pools: RemoteAgentConnectionPool[] = [];
    let remote: TerminalRemoteHosts | undefined;
    try {
      const controller = realLocalTerminalHostController(root.paths, hostProcesses);
      const binding = await controller.resolveAdmittedBinding();
      if (!binding) throw new Error("Missing disposable host binding");
      const launch = async () => {
        const pool = new RemoteAgentConnectionPool(
          makeLocalTerminalHostTransportFactory({
            resolveBinding: controller.resolveAdmittedBinding,
            proxyBinary: controller.proxyBinary,
            assertSocket: assertSecureLocalTerminalHostSocket,
          }),
        );
        pools.push(pool);
        const connection = await pool.getBound(
          LOCAL_TERMINAL_HOST_TARGET_ID,
          binding,
          LOCAL_TERMINAL_HOST_REQUIRED_CAPABILITIES,
        );
        expect(connection.agentEpoch).toBe(binding.expectedEpoch);
        const workspaceHandle = randomUUID();
        await new RemoteAgentWorkspaceClient(connection).openWorkspace(
          workspaceHandle,
          root.stateDir,
        );
        const requestDigest = randomBytes(32);
        const pty = await new RemoteAgentPtyClient(connection).create({
          workspaceHandle,
          requestDigest,
          cwd: "",
          shell: "/bin/sh",
          args: ["-i"],
          cols: 80,
          rows: 24,
          lifecycle: { lifecycleManaged: true },
        });
        const reservation = {
          resourceId: pty.ptyId,
          epoch: binding.expectedEpoch,
          digest: requestDigest.toString("hex"),
        };
        return { connection, pty, reservation };
      };
      const first = await launch();
      const peer = await launch();
      const warnings: string[] = [];
      remote = new TerminalRemoteHosts({
        sessions: () => [],
        keepRunningAfterQuit: () => false,
        onHostEvent: () => {},
        keptHosts: async () => [
          remoteAgentPtyHostWide(() => first.connection, [first.reservation]),
        ],
        log: (message) => warnings.push(message),
      });
      await remote.ensure(true);
      await runEffect(
        applyTerminalQuitPolicy({
          remote,
          keepRunningAfterQuit: () => false,
          runtime: () => undefined,
          resolveIntent: quitIntent("quit"),
        }),
      );
      expect(warnings).toEqual([]);
      await until(
        () => !hostProcesses.isAlive(first.pty.pid),
        "the quitting client's shell to exit",
      );
      let output = "";
      peer.pty.onData((data) => {
        output += data;
      });
      peer.pty.write("printf 'peer:%s\\n' $$\r");
      await until(
        () => output.includes(`peer:${peer.pty.pid}`),
        "fresh output from the peer's original shell",
      );
      await peer.pty.close(true);
    } finally {
      remote?.dispose();
      for (const pool of pools) pool.closeAll();
      for (const record of await makeLocalTerminalHostRegistry(root.paths).read()) {
        if (
          record.pid &&
          (await hostProcesses.verify(record.pid, record.pidStartTime)) === "verified"
        ) {
          hostProcesses.signal(record.pid, "SIGTERM");
          await hostProcesses.waitForExit(record.pid, 3000);
        }
      }
      await root.cleanup();
    }
  },
  30_000,
);
