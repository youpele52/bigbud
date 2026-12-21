import { ProjectId, ThreadId } from "@bigbud/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useStore } from "~/stores/main";
import { makeState, makeThread } from "~/stores/main/main.store.test.helpers";
import { useSideChatStore } from "~/stores/sideChat";

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

import { Comment03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { FolderIcon } from "lucide-react";
import { ProjectReferenceLocationBadge } from "../common/ProjectReferenceLocationBadge";
import { UserReferenceChips } from "./MessagesTimeline.userAttachments";

describe("UserReferenceChips", () => {
  beforeEach(() => {
    navigateMock.mockReset();
    const thread = makeThread();
    useStore.setState({
      ...makeState(thread),
      sidebarThreadsById: {},
      threadIdsByProjectId: {},
      threads: [],
    });
    useSideChatStore.setState({
      closedThreadId: null,
      closingThreads: {},
      presentation: "open",
      threadId: null,
    });
  });

  it("navigates to the attached thread when clicked", () => {
    const element = UserReferenceChips({
      threads: [
        {
          type: "thread",
          id: "attachment-thread-1",
          name: "loliiiie",
          mimeType: "application/x-bigbud-thread-reference",
          sizeBytes: 0,
          threadId: ThreadId.make("thread-loliiiie"),
          title: "loliiiie",
        },
      ],
    });
    const button = Array.isArray(element?.props.children)
      ? element.props.children[0]
      : element?.props.children;

    expect(button.props.children[0].type).toBe(HugeiconsIcon);
    expect(button.props.children[0].props.icon).toBe(Comment03Icon);

    button.props.onClick();

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/$threadId",
      params: { threadId: ThreadId.make("thread-loliiiie") },
    });
  });

  it("restores a live Sidecar attachment instead of navigating to it", () => {
    const sidecarThreadId = ThreadId.make("sidecar-thread");
    const sidecar = makeThread({ id: sidecarThreadId, purpose: "side-chat" });
    useStore.setState({ ...makeState(sidecar), threads: [sidecar] });
    const element = UserReferenceChips({
      threads: [
        {
          type: "thread",
          id: "attachment-sidecar",
          name: "Sidecar",
          mimeType: "application/x-bigbud-thread-reference",
          sizeBytes: 0,
          threadId: sidecarThreadId,
          title: "Sidecar",
        },
      ],
    });
    const button = Array.isArray(element?.props.children)
      ? element.props.children[0]
      : element?.props.children;

    button.props.onClick();

    expect(navigateMock).not.toHaveBeenCalled();
    expect(useSideChatStore.getState()).toMatchObject({
      presentation: "open",
      threadId: sidecarThreadId,
    });
  });

  it("renders project chips after thread chips with a location badge and no navigation", () => {
    const projectId = ProjectId.make("project-harness");
    const element = UserReferenceChips({
      threads: [],
      projects: [
        {
          type: "project",
          id: "attachment-project-1",
          name: "Harness Sync",
          mimeType: "application/x-bigbud-project-reference",
          sizeBytes: 0,
          projectId,
          title: "Harness Sync",
        },
      ],
    });
    const [chip] = element!.props.children;

    expect(chip.type).toBe("div");
    expect(chip.props.title).toBe("Project: Harness Sync");
    expect(chip.props.children[0].type).toBe(FolderIcon);
    expect(chip.props.children[1].props.children).toBe("Harness Sync");
    expect(chip.props.children[2].type).toBe(ProjectReferenceLocationBadge);
    expect(chip.props.children[2].props.projectId).toBe(projectId);
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("renders nothing without thread or project references", () => {
    expect(UserReferenceChips({ threads: [], projects: [] })).toBeNull();
  });
});
