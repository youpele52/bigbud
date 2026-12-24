import { Comment03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ProjectId } from "@bigbud/contracts";
import { FolderIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { ProjectReferenceLocationBadge } from "../common/ProjectReferenceLocationBadge";

import { ComposerFilePreviews } from "./ComposerFilePreviews";

describe("ComposerFilePreviews", () => {
  it("uses the Recents icon for thread-reference attachments", () => {
    const element = ComposerFilePreviews({
      composerFiles: [
        {
          type: "file",
          id: "attachment-thread-1",
          name: "Keep threads in...",
          mimeType: "application/x-bigbud-thread-reference",
          sizeBytes: 0,
          attachmentMode: "thread-reference",
          filePath: "",
          file: null,
        },
      ],
      resolvedTheme: "dark",
      onRemoveFile: vi.fn(),
    });
    const chip = element?.props.children[0];

    expect(chip.props.children[0].type).toBe(HugeiconsIcon);
    expect(chip.props.children[0].props.icon).toBe(Comment03Icon);
    expect(chip.props.children[0].props.className).toBe("size-3.5 shrink-0 opacity-70");
  });

  it("renders a project chip with a folder icon, location badge and remove button, no watch toggle", () => {
    const projectId = ProjectId.make("project-harness");
    const onRemoveFile = vi.fn();
    const element = ComposerFilePreviews({
      composerFiles: [
        {
          type: "file",
          id: "attachment-project-1",
          name: "Harness Sync",
          mimeType: "application/x-bigbud-project-reference",
          sizeBytes: 0,
          attachmentMode: "project-reference",
          filePath: "",
          file: null,
          projectId,
        },
      ],
      resolvedTheme: "dark",
      onRemoveFile,
      onToggleWatchForCompletion: vi.fn(),
    });
    const [icon, name, badge, watchToggle, removeButton] =
      element!.props.children[0].props.children;

    expect(icon.type).toBe(FolderIcon);
    expect(name.props.children).toBe("Harness Sync");
    expect(name.props.title).toBe("Project: Harness Sync");
    expect(badge.type).toBe(ProjectReferenceLocationBadge);
    expect(badge.props.projectId).toBe(projectId);
    expect(watchToggle).toBeNull();
    expect(removeButton.props["aria-label"]).toBe("Remove Harness Sync");
    removeButton.props.onClick();
    expect(onRemoveFile).toHaveBeenCalledWith("attachment-project-1");
  });
});
