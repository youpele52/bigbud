import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { RemoteAgentPtyProcess } from "../remote-agent/remoteAgentPtyClient.ts";
import { RemoteAgentPtyClient } from "../remote-agent/remoteAgentPtyClient.create.ts";
import { listConnectedPtys } from "../remote-agent/remoteAgentPtyInventory.ts";
import { remoteAgentRequestDigest } from "../remote-agent/remoteAgentRequestDigest.ts";
import { RemoteAgentWorkspaceClient } from "../remote-agent/remoteAgentWorkspaceClient.ts";
import { terminalHelperHandle, verifyTerminalHelper } from "./terminalHelper.protocol.ts";
export { terminalHelperHandle, verifyTerminalHelper } from "./terminalHelper.protocol.ts";

export function terminalHelperEnv(home: string): NodeJS.ProcessEnv {
  return { HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh", TERM: "xterm-256color" };
}

export interface TerminalHelperReservation {
  readonly epoch: string;
  readonly workspaceHandle: string;
  readonly ptyId: string;
  readonly digest: string;
}

interface Receipt extends TerminalHelperReservation {
  readonly pid: number;
}

/** Explicit local proof route only. The caller owns the foreground supervisor. */
export async function connectTerminalHelper(
  binaryPath: string,
  home: string,
  expectedEpoch?: string,
  workspaceRoot = home,
) {
  if ((await realpath(home)) !== home || (await realpath(workspaceRoot)) !== workspaceRoot)
    throw new Error("Expected a canonical absolute terminal root.");
  const connection = RemoteAgentConnection.local({
    binaryPath,
    args: ["--terminal-proxy"],
    env: terminalHelperEnv(home),
  });
  try {
    const epoch = verifyTerminalHelper(await connection.handshake(), expectedEpoch);
    const workspaceHandle = terminalHelperHandle(workspaceRoot);
    await new RemoteAgentWorkspaceClient(connection).openWorkspace(workspaceHandle, workspaceRoot);
    const inventory = () => listConnectedPtys(connection, epoch, AbortSignal.timeout(5000));
    const findOwned = async (reservation: TerminalHelperReservation) => {
      if (reservation.epoch !== epoch || reservation.workspaceHandle !== workspaceHandle)
        throw new Error("Unconfirmed terminal helper session.");
      const entry = (await inventory()).find((item) => item.ptyId === reservation.ptyId);
      if (
        !entry ||
        entry.state !== "running" ||
        !entry.pid ||
        entry.requestDigest.length !== 32 ||
        Buffer.from(entry.requestDigest).toString("hex") !== reservation.digest
      )
        throw new Error("Terminal helper receipt mismatch.");
      return entry;
    };
    return {
      epoch,
      workspaceHandle,
      inventory,
      close: () => connection.closeConfirmed(),
      // If the create reply was lost, inspect the original reservation. Never issue another create.
      async reconcileCreate(reservation: TerminalHelperReservation): Promise<Receipt> {
        const entry = await findOwned(reservation);
        return { ...reservation, pid: entry.pid };
      },
      async create(reserve?: (reservation: TerminalHelperReservation) => Promise<void>) {
        const input = {
          ptyId: randomUUID(),
          workspaceHandle,
          cwd: "",
          shell: "/bin/sh",
          args: ["-i"],
          cols: 80,
          rows: 24,
          lifecycle: { lifecycleManaged: true },
        };
        const requestDigest = remoteAgentRequestDigest(input);
        const reservation = Object.freeze({
          epoch,
          workspaceHandle,
          ptyId: input.ptyId,
          digest: Buffer.from(requestDigest).toString("hex"),
        });
        if (reserve) await reserve(reservation);
        const pty = await new RemoteAgentPtyClient(connection).create({
          ...input,
          requestDigest,
          strictAttach: true,
        });
        return {
          pty,
          receipt: { ...reservation, pid: pty.pid },
        };
      },
      // Only resume cleanly detached sessions, never infer or retry uncertain input.
      async attach(
        receipt: Receipt,
        cursor: { output: number; allocated: number; acknowledged: number },
      ) {
        const { output, allocated, acknowledged } = cursor;
        if (
          receipt.epoch !== epoch ||
          receipt.workspaceHandle !== workspaceHandle ||
          ![output, allocated, acknowledged].every(
            (value) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER,
          ) ||
          allocated !== acknowledged
        )
          throw new Error("Unconfirmed terminal helper session.");
        const entry = await findOwned(receipt);
        if (entry.pid !== receipt.pid) throw new Error("Terminal helper receipt mismatch.");
        if (output + 1 < entry.firstRetainedSequence || output >= entry.nextSequence)
          throw new Error("Terminal helper output gap.");
        const pty = new RemoteAgentPtyProcess(connection, entry.ptyId, undefined, entry.pid);
        try {
          pty.restoreSequences(output, allocated + 1, acknowledged);
          await pty.attach(output, undefined, { strictPid: entry.pid });
          return pty;
        } catch (error) {
          pty.detach();
          throw error;
        }
      },
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}
