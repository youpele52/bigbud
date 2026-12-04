import { describe, expect, it } from "vitest";

import { buildFileTargetMenuGroups } from "./FileTargetContextMenu.logic";

const all = {
  canOpenInBrowser: false,
  canOpenInFileViewer: false,
  canOpenDirectoryInternally: true,
  canOpenExternally: true,
  canCopyRelativePath: true,
  canCopyPath: true,
  canUsePathCheckpoints: true,
};

const labels = (groups: ReturnType<typeof buildFileTargetMenuGroups>) =>
  groups.map((group) => group.map((item) => item.label));

describe("file target context menu groups", () => {
  it("groups open | copy | capture | destructive with Delete right before Restore", () => {
    const groups = buildFileTargetMenuGroups({ ...all, deleteDisabledReason: null });
    expect(labels(groups)).toEqual([
      ["Open internally", "Open externally"],
      ["Copy path", "Copy relative path"],
      ["Capture path checkpoint"],
      ["Delete", "Restore path checkpoint"],
    ]);
    const destructive = groups[3]!;
    expect(destructive.every((item) => item.destructive)).toBe(true);
    expect(destructive[0]!.disabledReason).toBeUndefined();
  });

  it("offers remote downloads and explains the browser folder-download limit", () => {
    const desktop = buildFileTargetMenuGroups({
      ...all,
      canDownload: true,
      canSaveTo: true,
    });
    expect(labels(desktop)).toEqual([
      ["Open internally", "Open externally"],
      ["Copy path", "Copy relative path"],
      ["Download", "Save to"],
      ["Capture path checkpoint"],
      ["Restore path checkpoint"],
    ]);

    const browserFile = buildFileTargetMenuGroups({
      ...all,
      canDownload: true,
      canSaveTo: false,
    });
    expect(labels(browserFile).flat()).toContain("Download");
    expect(labels(browserFile).flat()).not.toContain("Save to");

    const browserFolder = buildFileTargetMenuGroups({
      ...all,
      downloadDisabledReason: "Folder downloads need the desktop app",
    });
    const download = browserFolder.flat().find((item) => item.id === "download");
    expect(download?.disabledReason).toBe("Folder downloads need the desktop app");
  });

  it("hides Delete where it is not offered and disables it with a reason when read only", () => {
    expect(labels(buildFileTargetMenuGroups(all)).flat()).not.toContain("Delete");
    const readOnly = buildFileTargetMenuGroups({
      ...all,
      canUsePathCheckpoints: false,
      deleteDisabledReason: "Direct SSH files can't be edited yet.",
    });
    expect(labels(readOnly)).toEqual([
      ["Open internally", "Open externally"],
      ["Copy path", "Copy relative path"],
      ["Delete"],
    ]);
    expect(readOnly[2]![0]!.disabledReason).toBe("Direct SSH files can't be edited yet.");
  });
});
