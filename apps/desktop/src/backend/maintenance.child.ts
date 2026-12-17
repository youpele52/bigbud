import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
  MaintenanceMessage,
  MaintenanceEvidenceCommand,
  MaintenanceEvidenceResult,
  DesktopFacts,
} from "@bigbud/contracts/server/maintenance.transport.ts";
import type {
  MaintenanceInput,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

type Handler = {
  replay: () => void;
  facts: () => DesktopFacts;
  run: (command: Extract<MaintenanceMessage, { type: "maintenance.run" }>) => Promise<boolean>;
  connected: () => void;
  evidence: (command: MaintenanceEvidenceCommand) => Promise<MaintenanceEvidenceResult>;
};
let handler: Handler | undefined;
let active: ChildProcess | undefined;
const pending = new Map<string, (result: MaintenanceSnapshot | boolean | null) => void>();
export function configureMaintenanceChild(next: Handler) {
  handler = next;
}
function send(child: ChildProcess, message: MaintenanceMessage) {
  if (!child.connected || active !== child) return false;
  try {
    child.send(message, (error) => {
      if (error && "id" in message) pending.get(message.id)?.(null);
    });
    return true;
  } catch {
    return false;
  }
}
export function maintenanceRequest(
  input: MaintenanceInput,
  presentation?: string,
): Promise<MaintenanceSnapshot | null> {
  return exchange({ type: "maintenance.request", input, presentation }).then((value) =>
    typeof value === "boolean" ? null : value,
  );
}
type Control = Extract<MaintenanceMessage, { type: "maintenance.control" }>;
export const maintenanceControl = async (action: Control["action"], receipt?: Control["receipt"]) =>
  (await exchange({ type: "maintenance.control", action, ...(receipt ? { receipt } : {}) })) ===
  true;
export const deliverObservation = async (observation: NonNullable<Control["observation"]>) =>
  (await exchange({ type: "maintenance.control", action: "observation", observation })) === true;
function exchange(
  command:
    | Pick<Control, "type" | "action" | "receipt" | "observation">
    | { type: "maintenance.request"; input: MaintenanceInput; presentation?: string | undefined },
) {
  const child = active;
  const api = handler;
  if (!child?.connected || !api || pending.size >= 32) return Promise.resolve(null);
  const id = randomUUID();
  return new Promise<MaintenanceSnapshot | boolean | null>((resolve) => {
    const timer = setTimeout(
      () => finish(null),
      command.type === "maintenance.control"
        ? 2500
        : command.input.action === "checkProgram"
          ? 60_000
          : 15000,
    );
    function finish(result: MaintenanceSnapshot | boolean | null) {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, finish);
    if (!send(child, { ...command, id, facts: api.facts() })) finish(null);
  });
}
export function attachMaintenance(child: ChildProcess) {
  if (!child.connected || !handler) return;
  const api = handler;
  active = child;
  const pulse = () => {
    if (child === active && child.connected) {
      send(child, { type: "maintenance.status", facts: api.facts() });
      api.replay();
    }
  };
  const timer = setInterval(pulse, 15000);
  timer.unref();
  child.on("message", (msg: MaintenanceMessage) => {
    if (active !== child || !msg) return;
    if (msg.type === "maintenance.response") pending.get(msg.id)?.(msg.snapshot);
    if (msg.type === "maintenance.confirm") pending.get(msg.id)?.(msg.ok);
    if (msg.type === "maintenance.evidence.request") {
      void api
        .evidence(msg.command)
        .catch(() => ({ ok: false, code: "unavailable" }) as const)
        .then((result) =>
          send(child, { type: "maintenance.evidence.response", id: msg.id, result }),
        );
    }
    if (msg.type === "maintenance.ready") {
      pulse();
      api.connected();
    }
    if (msg.type === "maintenance.run") {
      void api
        .run(msg)
        .catch(() => false)
        .then((accepted) =>
          send(child, { type: "maintenance.reply", id: msg.id, accepted, facts: api.facts() }),
        );
    }
  });
  const close = () => {
    clearInterval(timer);
    if (active === child) {
      active = undefined;
      for (const finish of pending.values()) finish(null);
    }
  };
  child.once("disconnect", close);
  child.once("exit", close);
}
