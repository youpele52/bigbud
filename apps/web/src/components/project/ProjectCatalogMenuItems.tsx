import type { ProjectCatalogScope } from "@bigbud/contracts";

import { loadMoreProjectCatalog } from "~/routes/-__root.bounded-bootstrap";
import { readNativeApi } from "~/rpc/nativeApi";
import { useStore } from "~/stores/main";
import { MenuItem } from "../ui/menu";

export function ProjectCatalogLoadMore({
  scope,
  onLoad,
}: {
  scope: ProjectCatalogScope;
  onLoad?: () => void;
}) {
  const cursor = useStore((state) => state.projectCatalogCursorByScope[scope]);
  const loading = useStore((state) => state.projectCatalogLoadingByScope[scope]);
  const remaining = useStore((state) => state.projectCatalogRemainingCountByScope[scope]);
  const error = useStore((state) => state.projectCatalogErrorByScope[scope]);
  const retryHead = useStore((state) => state.projectCatalogRetryHeadByScope[scope]);
  if (!retryHead && cursor == null) return null;

  const count = Math.min(5, remaining ?? 5);
  const item = scope === "remote" ? "workspace" : "project";
  return (
    <MenuItem
      className="min-h-6 rounded-md text-xs text-muted-foreground/60 data-highlighted:text-muted-foreground/80 sm:min-h-6 sm:text-xs"
      disabled={loading}
      closeOnClick={false}
      onClick={() => {
        const api = readNativeApi();
        if (api) {
          onLoad?.();
          void loadMoreProjectCatalog({ api, scope }).catch(() => undefined);
        }
      }}
    >
      {loading
        ? `Loading ${item}s...`
        : error
          ? `Retry loading ${item}s`
          : `Load ${count} more ${item}${count === 1 ? "" : "s"}`}
    </MenuItem>
  );
}
