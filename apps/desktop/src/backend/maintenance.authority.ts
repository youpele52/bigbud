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
    confirm: (nonce?: string) => !!nonce && presentations.get(nonce)?.() === true,
    async request(
      sender: Sender,
      input: MaintenanceInput,
      send: (nonce?: string) => Promise<MaintenanceSnapshot | null>,
    ) {
      const focused = () => !sender.isDestroyed() && sender.isFocused();
      if (input.action !== "snapshot" && !focused()) return null;
      const change =
        input.action === "settings" || input.action === "toggle" || input.action === "skip";
      if (change) pending++;
      const nonce = input.action === "present" ? randomUUID() : undefined;
      if (nonce) {
        const url = sender.getURL();
        presentations.set(nonce, () => focused() && sender.getURL() === url);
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
