import * as FS from "node:fs/promises";
import type { Dirent } from "node:fs";
import * as Path from "node:path";

export async function orderClaudeEntries(entries: Dirent<string>[], directory: string) {
  const ordered: { entry: Dirent<string>; modifiedAt: number }[] = [];
  let partial = false;
  const batchSize = 16;
  for (let index = 0; index < entries.length; index += batchSize) {
    const batch = entries.slice(index, index + batchSize);
    ordered.push(
      ...(await Promise.all(
        batch.map(async (entry) => {
          try {
            const info = await FS.lstat(Path.join(directory, entry.name));
            return { entry, modifiedAt: info.mtimeMs };
          } catch {
            partial = true;
            return { entry, modifiedAt: Number.NEGATIVE_INFINITY };
          }
        }),
      )),
    );
  }
  return {
    entries: ordered
      .toSorted(
        (left, right) =>
          right.modifiedAt - left.modifiedAt || left.entry.name.localeCompare(right.entry.name),
      )
      .map(({ entry }) => entry),
    partial,
  };
}
