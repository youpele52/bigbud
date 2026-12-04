import { describe, expect, it } from "vitest";

import {
  acceptsTerminalDrop,
  readDroppedTerminalPaths,
  shouldUseTerminalTransfer,
} from "./TerminalViewport.drop";
import { planTerminalDrop } from "./TerminalViewport.paste.logic";
import { formatTerminalPath, formatTerminalPathPastes } from "./TerminalViewport.paths";

describe("terminal drop helpers", () => {
  it("accepts internal file-panel drags and native file drags", () => {
    expect(acceptsTerminalDrop(["application/x-bigbud-files-panel-entry"])).toBe(true);
    expect(acceptsTerminalDrop(["Files"])).toBe(true);
    expect(acceptsTerminalDrop(["text/plain"])).toBe(false);
  });

  it("routes large native drops and folders through transfers", () => {
    const large = {
      origin: "native",
      path: "/tmp/large",
      file: { size: 10 * 1024 * 1024 + 1 } as unknown as File,
    } as const;
    const small = {
      origin: "native",
      path: "/tmp/small",
      file: { size: 10 * 1024 * 1024 } as unknown as File,
    } as const;
    expect(shouldUseTerminalTransfer({ paths: [large], containsFolder: false })).toBe(true);
    expect(shouldUseTerminalTransfer({ paths: [small], containsFolder: false })).toBe(false);
    expect(shouldUseTerminalTransfer({ paths: [], containsFolder: true })).toBe(true);
  });

  it("reads an internal files panel drag path before native files", () => {
    expect(
      readDroppedTerminalPaths({
        dataTransfer: {
          types: ["application/x-bigbud-files-panel-entry"],
          files: [] as unknown as FileList,
          getData: () =>
            JSON.stringify({
              name: "README.md",
              path: "/Users/youpele/DevWorld/bigbud/README.md",
              entryKind: "file",
            }),
        },
        readNativeFilePath: () => "",
      }),
    ).toEqual([{ path: "/Users/youpele/DevWorld/bigbud/README.md", origin: "internal" }]);
  });

  it("preserves remote source identity for terminal routing", () => {
    expect(
      readDroppedTerminalPaths({
        dataTransfer: {
          types: ["application/x-bigbud-files-panel-entry"],
          files: [] as unknown as FileList,
          getData: () =>
            JSON.stringify({
              name: "README.md",
              path: "/remote/project/README.md",
              entryKind: "file",
              executionTargetId: "remote-a",
              workspaceRoot: "/remote/project",
            }),
        },
        readNativeFilePath: () => "",
      }),
    ).toEqual([
      {
        path: "/remote/project/README.md",
        origin: "internal",
        executionTargetId: "remote-a",
      },
    ]);
  });

  it("pastes a remote Files entry on its own host's terminal exactly as a local entry", () => {
    const pasted = (entry: object, host: "local" | "remote") => {
      // What every Files drag gives a drop target: the icon's HTML drag, the name's native
      // drag and the file preview header all carry just this one entry.
      const dataTransfer = {
        types: ["application/x-bigbud-files-panel-entry"],
        files: [] as unknown as FileList,
        getData: () => JSON.stringify(entry),
      };
      expect(acceptsTerminalDrop(dataTransfer.types)).toBe(true);
      const plan = planTerminalDrop({
        dropped: readDroppedTerminalPaths({ dataTransfer, readNativeFilePath: () => "" }),
        host,
      });
      if (plan.kind !== "deliver") throw new Error(`Expected a delivery, got ${plan.kind}.`);
      return formatTerminalPathPastes(
        plan.items.map((item) => (item.kind === "path" ? item.path : "")),
        "posix",
        false,
      );
    };
    for (const entryKind of ["file", "directory"]) {
      const entry = { name: "My notes", path: "/srv/app/My notes", entryKind };
      const remote = { ...entry, executionTargetId: "ssh:host=box", workspaceRoot: "/srv/app" };
      expect(pasted(remote, "remote")).toBe("/srv/app/My\\ notes");
      expect(pasted(remote, "remote")).toBe(pasted(entry, "local"));
    }
  });

  it("reads native file paths when available", () => {
    const files = [{ name: "a.ts" }, { name: "b.ts" }] as unknown as FileList;

    expect(
      readDroppedTerminalPaths({
        dataTransfer: {
          types: ["Files"],
          files,
          getData: () => "",
        },
        readNativeFilePath: (file) => `/tmp/${file.name}`,
      }),
    ).toEqual([
      { path: "/tmp/a.ts", origin: "native", file: files[0] },
      { path: "/tmp/b.ts", origin: "native", file: files[1] },
    ]);
  });

  it("pastes several paths as one bracketed paste each, separated by a space", () => {
    expect(formatTerminalPathPastes(["/tmp/a.ts", "/tmp/b c.ts"], "posix", true)).toBe(
      "\x1b[200~/tmp/a.ts\x1b[201~ \x1b[200~/tmp/b\\ c.ts\x1b[201~",
    );
    expect(formatTerminalPathPastes(["/tmp/a.ts", "/tmp/b.ts"], "posix", false)).toBe(
      "/tmp/a.ts /tmp/b.ts",
    );
  });

  it("escapes POSIX paths so every TUI and shell reads one absolute path", () => {
    expect(formatTerminalPath("/Users/youpele/Documents/Obsidian Vault", "posix")).toBe(
      "/Users/youpele/Documents/Obsidian\\ Vault",
    );
    expect(formatTerminalPath("/tmp/it's here", "posix")).toBe("/tmp/it\\'s\\ here");
    expect(formatTerminalPath('/tmp/a$b`c"d!(e)~&;|*?#<>[]{}^', "posix")).toBe(
      '/tmp/a\\$b\\`c\\"d\\!\\(e\\)\\~\\&\\;\\|\\*\\?\\#\\<\\>\\[\\]\\{\\}\\^',
    );
    expect(formatTerminalPath("/tmp/café_1.0-x+y@z:%=,.png", "posix")).toBe(
      "/tmp/café_1.0-x+y@z:%=,.png",
    );
    expect(formatTerminalPath("/tmp/line\nbreak", "posix")).toBe("'/tmp/line\nbreak'");
  });

  it("quotes dropped paths for Windows cmd shells", () => {
    expect(formatTerminalPath("C:\\Users\\youpele\\Obsidian Vault", "cmd")).toBe(
      '"C:\\Users\\youpele\\Obsidian Vault"',
    );
  });

  it("quotes dropped paths for PowerShell shells", () => {
    expect(formatTerminalPath("C:\\Users\\youpele\\it's here", "powershell")).toBe(
      "'C:\\Users\\youpele\\it''s here'",
    );
  });

  it("converts Windows paths for MSYS-compatible shells", () => {
    expect(formatTerminalPath("C:\\Users\\youpele\\Obsidian Vault", "msys")).toBe(
      "'/c/Users/youpele/Obsidian Vault'",
    );
  });

  it("converts Windows paths for WSL shells", () => {
    expect(formatTerminalPath("C:\\Users\\youpele\\Obsidian Vault", "wsl")).toBe(
      "'/mnt/c/Users/youpele/Obsidian Vault'",
    );
  });
});
