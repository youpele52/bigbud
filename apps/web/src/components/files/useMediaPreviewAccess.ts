import { useState, useEffect } from "react";
import { needsPreviewGrant, workspacePreviewAccess } from "../../lib/workspacePreviewAccess";

export function useMediaPreviewAccess(raw: string, executionTargetId: string | undefined) {
  const required = needsPreviewGrant(executionTargetId);
  const [result, setResult] = useState<{ raw: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!required) return;
    let current = true;
    void Promise.resolve()
      .then(() => workspacePreviewAccess(raw))
      .then(
        (url) => {
          if (current) setResult({ raw, url });
        },
        () => {
          if (current) setResult({ raw, url: null });
        },
      );
    return () => {
      current = false;
    };
  }, [required, raw]);
  if (!required) return { url: raw, failed: false };
  return {
    url: result?.raw === raw ? (result.url ?? "") : "",
    failed: result?.raw === raw && result.url === null,
  };
}
