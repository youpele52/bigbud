import {
  TRANSFER_UPLOAD_PART_BYTES,
  TRANSFER_RESUME_WINDOW_MS,
} from "@bigbud/contracts/transfer/transfer.limits.ts";
import type { BrowserUploadBeginInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { backendScopedKey } from "../../lib/backendScopedStorage";

interface Ticket {
  id: string;
  key: string;
  expiresAt: number;
}
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const digest = async (data: ArrayBuffer) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));

export async function browserUploadCheckpoint(
  file: File,
  input: BrowserUploadBeginInput,
  origin: string,
) {
  const storageKey = backendScopedKey("browser-upload-recovery:v1");
  if (!storageKey || !globalThis.crypto?.subtle || !file.size) return undefined;
  let storage: Storage;
  try {
    storage = window.sessionStorage;
    if (!storage) return undefined;
  } catch {
    return undefined;
  }
  const read = (): Ticket[] => {
    const value: unknown = JSON.parse(storage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (row): row is Ticket =>
          !!row &&
          typeof row === "object" &&
          /^[a-f0-9]{64}$/.test(row.id) &&
          /^[a-f0-9]{64}$/.test(row.key) &&
          Number.isSafeInteger(row.expiresAt) &&
          row.expiresAt > Date.now(),
      )
      .slice(-16);
  };
  const chunks: string[] = [];
  for (let offset = 0; offset < file.size; offset += TRANSFER_UPLOAD_PART_BYTES) {
    chunks.push(
      await digest(
        await file
          .slice(offset, Math.min(file.size, offset + TRANSFER_UPLOAD_PART_BYTES))
          .arrayBuffer(),
      ),
    );
  }
  const id = await digest(
    new TextEncoder().encode(
      JSON.stringify([
        origin,
        input.destination.executionTargetId,
        input.destination.workspaceRoot,
        input.destination.relativePath,
        input.placement,
        file.name,
        file.size,
        chunks,
      ]),
    ).buffer,
  );
  try {
    const tickets = read();
    const existing = tickets.find((row) => row.id === id);
    const key = existing?.key ?? hex(crypto.getRandomValues(new Uint8Array(32)));
    if (!existing)
      storage.setItem(
        storageKey,
        JSON.stringify([
          ...tickets.slice(-15),
          { id, key, expiresAt: Date.now() + TRANSFER_RESUME_WINDOW_MS },
        ]),
      );
    return {
      resume: { key, chunks },
      retry: !!existing,
      forget() {
        try {
          storage.setItem(
            storageKey,
            JSON.stringify(read().filter((row) => row.id !== id || row.key !== key)),
          );
        } catch {
          /* Browser storage may no longer be available. */
        }
      },
    };
  } catch {
    return undefined;
  }
}
