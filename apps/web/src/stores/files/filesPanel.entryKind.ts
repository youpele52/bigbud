import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { readNativeApi } from "../../rpc/nativeApi";

/** Directory listings return workspace-relative entry paths, even for nested directories. */
export async function lookupFilesPanelEntryKind(
  cwd: string,
  relativePath: string,
  executionTargetId?: ExecutionTargetId,
): Promise<"file" | "directory" | undefined> {
  const api = readNativeApi();
  if (!api || !relativePath) return undefined;
  const slash = relativePath.lastIndexOf("/");
  const parent = slash < 0 ? "" : relativePath.slice(0, slash);
  const { entries } = await api.projects.listDirectory({
    cwd,
    ...(executionTargetId ? { executionTargetId } : {}),
    ...(parent ? { relativePath: parent } : {}),
  });
  return entries.find((entry) => !entry.nameNotUtf8 && entry.path === relativePath)?.kind;
}
