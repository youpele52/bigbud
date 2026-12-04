import type { GitStatusResult } from "@bigbud/contracts";

type WorkingTreeFiles = GitStatusResult["workingTree"]["files"];

/**
 * The Changes tab always previews one real file: the user's pick while it still exists,
 * otherwise the first changed file. Null only when the tree has no changed files, so an
 * unscoped, whole-tree diff is never the default.
 */
export function resolveChangedFilePath(input: {
  readonly files: WorkingTreeFiles | undefined;
  readonly selectedPath: string | null;
}): string | null {
  const files = input.files;
  if (!files?.length) return null;
  return input.selectedPath && files.some((file) => file.path === input.selectedPath)
    ? input.selectedPath
    : (files[0]?.path ?? null);
}
