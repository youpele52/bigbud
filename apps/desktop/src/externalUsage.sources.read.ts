import * as FS from "node:fs/promises";
import * as Path from "node:path";

const MAX_FILE_BYTES = 1_000_000;

export async function safeReadUsageFile(filePath: string, root: string): Promise<string | null> {
  try {
    const before = await FS.lstat(filePath);
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_FILE_BYTES) return null;
    const real = await FS.realpath(filePath);
    if (!real.startsWith(`${root}${Path.sep}`)) return null;
    const handle = await FS.open(real, "r");
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== before.size
      )
        return null;
      const data = Buffer.alloc(opened.size + 1);
      let read = 0;
      while (read < data.length) {
        const result = await handle.read(data, read, data.length - read, read);
        if (result.bytesRead === 0) break;
        read += result.bytesRead;
      }
      const after = await handle.stat();
      if (read !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs)
        return null;
      return data.subarray(0, read).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
