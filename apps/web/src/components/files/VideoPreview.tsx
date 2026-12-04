import { isRemoteExecutionTargetId } from "@bigbud/contracts";
import { AlertCircleIcon } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

import { useMediaPreviewAccess } from "./useMediaPreviewAccess";
import { buildWorkspaceFilePreviewUrl } from "../../lib/workspaceFilePreview";
import { openPathInPreferredApp } from "../../models/editor";
import { readNativeApi } from "../../rpc/nativeApi";
import { Button } from "../ui/button";
import { showFilePreviewContextMenu } from "./FilePreview.contextMenu";
import { buildAbsolutePreviewPath, buildFilePreviewBreadcrumb } from "./FilePreview.logic";
import { FilePreviewHeader } from "./FilePreviewHeader";
import { useFilePreviewRefresh } from "./useFilePreviewRefresh";
import type { FilePreviewNavigationProps } from "./FilePreview.types";
import { BigbudLoader } from "../layout/BigbudLoader";
import { getMediaPreviewPhase } from "./mediaPreviewState";

interface VideoPreviewProps extends FilePreviewNavigationProps {
  cwd: string;
  relativePath: string;
  executionTargetId?: string | undefined;
  projectName?: string | undefined;
}

export const VideoPreview = memo(function VideoPreview({
  cwd,
  relativePath,
  executionTargetId,
  projectName,
  canNavigateBack,
  canNavigateForward,
  onNavigateBack,
  onNavigateForward,
  onClose,
  onPreviewLoadError,
}: VideoPreviewProps) {
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [errorUrl, setErrorUrl] = useState<string | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const breadcrumb = useMemo(
    () => buildFilePreviewBreadcrumb(projectName, cwd, relativePath),
    [cwd, projectName, relativePath],
  );
  const absolutePath = useMemo(
    () => buildAbsolutePreviewPath(cwd, relativePath),
    [cwd, relativePath],
  );
  const refreshPreview = useCallback(() => {
    setPreviewVersion((current) => current + 1);
  }, []);
  const rawUrl = useMemo(() => {
    const url = buildWorkspaceFilePreviewUrl({
      cwd,
      relativePath,
      executionTargetId,
    });
    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}v=${previewVersion}`;
  }, [cwd, executionTargetId, previewVersion, relativePath]);

  useFilePreviewRefresh({
    cwd,
    relativePath,
    executionTargetId,
    refreshPreview,
  });

  const { url: videoUrl, failed } = useMediaPreviewAccess(rawUrl, executionTargetId);
  const phase = getMediaPreviewPhase({ url: videoUrl, loadedUrl, errorUrl });
  const loadError = failed || phase === "error";
  const loading = phase === "loading";

  const handleOpenExternally = useCallback(() => {
    const api = readNativeApi();
    if (!api) return;
    void openPathInPreferredApp(api, absolutePath).catch((error) => {
      console.error("Failed to open file:", error);
    });
  }, [absolutePath]);

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();

      void showFilePreviewContextMenu({
        position: { x: event.clientX, y: event.clientY },
        executionTargetId,
        absolutePath,
        relativePath,
        selectedText: "",
        canSelectAll: false,
      });
    },
    [absolutePath, executionTargetId, relativePath],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--app-shell-pane-fill)]">
      <FilePreviewHeader
        breadcrumb={breadcrumb}
        absolutePath={absolutePath}
        canNavigateBack={canNavigateBack}
        canNavigateForward={canNavigateForward}
        onNavigateBack={onNavigateBack}
        onNavigateForward={onNavigateForward}
        onClose={onClose}
        onContextMenu={handleContextMenu}
      />
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4"
        onContextMenu={handleContextMenu}
      >
        {loadError ? (
          <div className="flex max-w-sm flex-col items-center gap-3 p-3 text-center text-sm text-destructive/80">
            <div className="flex gap-2">
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
              <span>
                Failed to load video preview. The codec may not be supported in this browser.
              </span>
            </div>
            {isRemoteExecutionTargetId(executionTargetId) ? null : (
              <Button type="button" variant="outline" size="sm" onClick={handleOpenExternally}>
                Open in default app
              </Button>
            )}
          </div>
        ) : (
          <>
            {loading ? (
              <div className="absolute inset-0">
                <BigbudLoader label="Loading video preview..." />
              </div>
            ) : null}
            <video
              key={videoUrl}
              src={videoUrl || undefined}
              controls
              playsInline
              preload="metadata"
              className={`max-h-full max-w-full ${loading ? "invisible" : ""}`}
              onLoadedMetadata={() => {
                setLoadedUrl(videoUrl);
                setErrorUrl(null);
              }}
              onError={() => {
                setErrorUrl(videoUrl);
                onPreviewLoadError?.();
              }}
            >
              <track kind="captions" />
            </video>
          </>
        )}
      </div>
    </div>
  );
});
