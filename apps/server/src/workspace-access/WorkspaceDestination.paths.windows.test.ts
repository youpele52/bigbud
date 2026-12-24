import { describe, expect, it } from "vitest";

import { destinationPath, destinationPaths } from "./WorkspaceDestination.paths.ts";

// Mirrors `scoped.windows.names.tests.rs`: the server must refuse every name the Windows
// owner refuses, so a selection never reaches an owner that would alias it.
describe("Windows destination paths", () => {
  it("keeps drive-letter paths in Windows syntax", () => {
    expect(destinationPath("C:\\Users\\me\\project", "win32")).toBe("C:\\Users\\me\\project");
    expect(destinationPath("D:/work/app", "win32")).toBe("D:\\work\\app");
    expect(destinationPaths("win32").join("C:\\work", "src", "main.rs")).toBe(
      "C:\\work\\src\\main.rs",
    );
  });

  it("refuses 8.3 short names and every reserved device number", () => {
    for (const path of [
      "C:\\PROGRA~1\\app",
      "C:\\Users\\RUNNER~1",
      "C:\\x\\LONGF~12.TXT",
      "C:\\x\\COM0",
      "C:\\x\\lpt0.log",
      "C:\\x\\COM¹",
    ])
      expect(destinationPath(path, "win32"), path).toBeNull();
  });

  it("keeps ordinary names that merely contain a tilde", () => {
    for (const path of ["C:\\x\\file~name.txt", "C:\\x\\~1", "C:\\x\\notes~draft", "C:\\x\\COM10"])
      expect(destinationPath(path, "win32"), path).toBe(path);
  });
});
