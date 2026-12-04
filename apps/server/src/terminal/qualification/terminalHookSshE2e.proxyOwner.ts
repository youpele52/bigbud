import type { RemoteAgentProxyOwner } from "../../remote-agent/remoteAgentConnection.owner.ts";
import type { TerminalHookSshFixture } from "./terminalHookSshE2e.container.ts";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** A test owner that opens the pinned agent proxy over the fixture's strict-key SSH channel. */
export function terminalHookSshProxyOwner(fixture: TerminalHookSshFixture): RemoteAgentProxyOwner {
  return {
    openAgentProxy: async (target, signal) => {
      signal?.throwIfAborted();
      const runtime = target.runtime;
      if (target.executionTargetId !== fixture.targetId) {
        throw new Error("The SSH fixture owner received an unexpected target.");
      }
      const command =
        `BIGBUD_AGENT_STATE_DIR=${shellQuote(runtime.statePath)} ` +
        `${shellQuote(runtime.binaryPath)} --proxy`;
      const child = fixture.spawnSsh(command);
      const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      const abort = () => child.kill("SIGTERM");
      signal?.addEventListener("abort", abort, { once: true });
      child.once("close", () => signal?.removeEventListener("abort", abort));
      return {
        pipes: { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr },
        exit,
        close: async ({ mode, timeoutMs }) => {
          if (mode === "graceful") child.stdin.end();
          else child.kill("SIGTERM");
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              exit,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("SSH proxy did not exit.")), timeoutMs);
              }),
            ]);
          } catch (error) {
            child.kill("SIGKILL");
            await exit;
            if (mode === "graceful") throw error;
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        },
      };
    },
  };
}
