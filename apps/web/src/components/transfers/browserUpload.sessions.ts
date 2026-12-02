const activeUploads = new Map<string, AbortController>();

export function registerBrowserUpload(transferId: string, controller: AbortController) {
  activeUploads.set(transferId, controller);
}

export function unregisterBrowserUpload(transferId: string) {
  activeUploads.delete(transferId);
}

export function isBrowserUploadActive(transferId: string) {
  return activeUploads.has(transferId);
}

export function abortBrowserUpload(transferId: string | "all"): number {
  const targets =
    transferId === "all" ? [...activeUploads.values()] : [activeUploads.get(transferId)];
  let aborted = 0;
  for (const controller of targets) {
    if (!controller || controller.signal.aborted) continue;
    controller.abort();
    aborted += 1;
  }
  return aborted;
}
