import { createMaintenanceEvidenceRpc } from "./evidence.ts";
import { randomUUID } from "node:crypto";
import * as Schema from "effect/Schema";
import {
  MaintenanceInput,
  type MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import type {
  MaintenanceMessage,
  DesktopFacts,
} from "@bigbud/contracts/server/maintenance.transport.ts";

type Control = Extract<MaintenanceMessage, { type: "maintenance.control" }>;
export interface MaintenanceOwner {
  request: (input: MaintenanceInput) => Promise<MaintenanceSnapshot>;
  control: (command: Control) => Promise<boolean>;
  changed: (facts: DesktopFacts) => void;
}
function send(message: MaintenanceMessage) {
  if (!process.connected || !process.send) return false;
  try {
    process.send(message, () => {});
    return true;
  } catch {
    return false;
  }
}
/** Only Electron main has the inherited channel. Do not mount on web, mobile or remote RPC. */
export function desktopTransport() {
  let facts: DesktopFacts | undefined;
  let latest = 0;
  let owner: MaintenanceOwner | undefined;
  const waiting = new Map<string, (ok: boolean | undefined) => void>();
  const evidence = createMaintenanceEvidenceRpc(send, 1500);
  const receive = (message: MaintenanceMessage) => {
    if (message?.type === "maintenance.evidence.response") {
      evidence.receive(message);
      return;
    }
    if (
      !message ||
      typeof message !== "object" ||
      !("facts" in message) ||
      !message.facts?.state ||
      !owner
    )
      return;
    const value = message.facts;
    facts = value;
    latest = Date.now();
    owner.changed(value);
    if (message.type === "maintenance.reply") {
      waiting.get(message.id)?.(message.accepted);
      return;
    }
    if (message.type === "maintenance.request" && Schema.is(MaintenanceInput)(message.input)) {
      const reply = (snapshot: MaintenanceSnapshot | null) =>
        send({ type: "maintenance.response", id: message.id, snapshot });
      const input = message.input;
      const api = owner;
      const deliver = async () => {
        if (
          "incidentId" in input &&
          (!message.presentation ||
            !(await transport.run(
              "confirm-presentation",
              null,
              Date.now() + 1500,
              message.presentation,
            )))
        )
          return null;
        return api.request(input);
      };
      void deliver().then(reply, () => reply(null));
    }
    if (message.type === "maintenance.control") {
      const reply = (ok: boolean) => send({ type: "maintenance.confirm", id: message.id, ok });
      void owner.control(message).then(reply, () => reply(false));
    }
  };
  const transport = {
    evidence: evidence.request,
    start(api: MaintenanceOwner) {
      owner = api;
      process.on("message", receive);
      send({ type: "maintenance.ready" });
    },
    facts: () => (process.connected && Date.now() - latest < 45_000 ? facts : undefined),
    run(
      action: Extract<MaintenanceMessage, { type: "maintenance.run" }>["action"],
      version: string | null,
      until: number,
      operationId?: string,
      policyGeneration?: string,
    ) {
      if (!owner || waiting.size >= 4) return Promise.resolve(false);
      return new Promise<boolean>((resolve, reject) => {
        const id = randomUUID();
        const timeout = setTimeout(
          () => finish(undefined),
          action === "download" ? 300_000 : 30_000,
        );
        function finish(ok: boolean | undefined) {
          waiting.delete(id);
          clearTimeout(timeout);
          if (ok === undefined && action === "download")
            reject(new Error("Desktop download outcome unknown"));
          else resolve(ok === true);
        }
        waiting.set(id, finish);
        if (
          !send({
            type: "maintenance.run",
            id,
            action,
            version,
            until,
            policyGeneration,
            ...(operationId ? { operationId } : {}),
          })
        )
          finish(false);
      });
    },
    close() {
      owner = undefined;
      evidence.close();
      process.off("message", receive);
      for (const finish of waiting.values()) finish(undefined);
    },
  };
  return transport;
}
export type DesktopTransport = ReturnType<typeof desktopTransport>;
