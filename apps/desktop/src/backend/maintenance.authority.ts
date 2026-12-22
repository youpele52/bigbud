import { randomUUID } from "node:crypto";
import type {
  MaintenanceInput,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

type Sender = { id: number; isFocused(): boolean; isDestroyed(): boolean; getURL(): string };
export function maintenanceAuthority(now = Date.now) {
  let generation: string = randomUUID();
  let pending = 0;
  const notices = new Map<string, { sender: number; until: number; acknowledged?: boolean }>();
  const presentations = new Map<string, () => boolean>();
  const current = () => (pending ? undefined : generation);
  return {
    current,
    permits: (token?: string) => !!token && token === current(),
    confirm: (nonce?: string) => {
      if (!nonce) return false;
      const verify = presentations.get(nonce);
      presentations.delete(nonce);
      return verify?.() === true;
    },
    async request(
      sender: Sender,
      input: MaintenanceInput,
      send: (nonce?: string) => Promise<MaintenanceSnapshot | null>,
    ) {
      const focused = () => !sender.isDestroyed() && sender.isFocused();
      if (input.action !== "snapshot" && !focused()) return null;
      const change = [
        "settings",
        "toggle",
        "toggleChecks",
        "skip",
        "saveCommand",
        "removeCommand",
      ].includes(input.action);
      if (change) pending++;
      const nonce = "incidentId" in input ? randomUUID() : undefined;
      if (nonce) {
        const url = sender.getURL();
        const until = now() + 5000;
        presentations.set(nonce, () => now() < until && focused() && sender.getURL() === url);
      }
      try {
        if (input.action === "ack" && notices.get(input.eventId)?.sender !== sender.id) return null;
        const result = await send(nonce);
        if (!result) return null;
        if (input.action === "ack") {
          const lease = notices.get(input.eventId);
          if (lease) lease.acknowledged = true;
        }
        const time = now();
        for (const [key, lease] of notices) if (lease.until <= time) notices.delete(key);
        const notifications =
          input.action === "snapshot" && focused()
            ? result.notifications.filter((item) => {
                const existing = notices.get(item.id);
                if (existing) return !existing.acknowledged && existing.sender === sender.id;
                notices.set(item.id, { sender: sender.id, until: time + 15000 });
                return true;
              })
            : [];
        return { ...result, notifications };
      } finally {
        if (change) {
          generation = randomUUID();
          pending--;
        }
        if (nonce) presentations.delete(nonce);
      }
    },
  };
}
