import { readNativeApi } from "../rpc/nativeApi";
import { resolveWsHttpOrigin } from "../rpc/wsHttpOrigin";
import { toastManager } from "../components/ui/toast";
import { openNewBrowserTab } from "../stores/browser/browserPanel.actions";

export function needsPreviewGrant(executionTargetId?: string | null) {
  return (
    executionTargetId?.startsWith("ssh:") === true &&
    new URLSearchParams(executionTargetId.slice(4)).get("transport") !== "agent"
  );
}

// Only call for a URL built for the file being opened, not arbitrary links or tab restores.
export function workspacePreviewAccess(url: string): string | Promise<string> {
  const base = resolveWsHttpOrigin() || globalThis.location?.origin || "http://localhost";
  const parsed = new URL(url, base);
  const executionTargetId = parsed.searchParams.get("executionTargetId");
  if (!executionTargetId || !needsPreviewGrant(executionTargetId)) return url;
  return (async () => {
    if (
      parsed.origin !== new URL(base).origin ||
      !["/api/workspace-file-preview", "/api/workspace-pdf-viewer"].includes(parsed.pathname)
    )
      throw new Error("Invalid preview destination");
    const api = readNativeApi();
    if (!api) throw new Error("The workspace is not connected");
    const grant = await api.projects.authorizeFilePreview({
      executionTargetId,
      cwd: parsed.searchParams.get("cwd") ?? "",
      relativePath: parsed.searchParams.get("relativePath") ?? "",
    });
    parsed.searchParams.set("grant", grant);
    return parsed.href;
  })();
}

export function openWorkspacePreviewTab({ url }: { url: string }): void {
  const access = workspacePreviewAccess(url);
  if (typeof access === "string") openNewBrowserTab({ url: access });
  else
    void access
      .then((url) => openNewBrowserTab({ url }))
      .catch(() =>
        toastManager.add({ type: "error", title: "Unable to authorize this remote file preview." }),
      );
}
