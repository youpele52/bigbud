import { describe, expect, it } from "vitest";

import { buildRemoteTargetMenuItems } from "../../lib/remoteTargetMenu";
import {
  buildThreadContextMenuItems,
  resolveThreadElevatorSummary,
} from "./Sidebar.threadActions.menu";

const thread = {
  title: "Fix login",
  elevatorSummary: null,
  pinnedAt: null,
  organization: undefined,
};
const ids = (items: ReturnType<typeof buildThreadContextMenuItems>) =>
  items.filter((item) => !item.separator && !item.children).map((item) => item.id);

describe("thread context menu", () => {
  it("puts Reconnect and Disconnect in their own section above Delete for SSH-workspace threads", () => {
    const items = buildThreadContextMenuItems({
      thread,
      canEditRemoteWorkspace: true,
      remoteItems: buildRemoteTargetMenuItems({
        executionTargetId: "ssh:host=ice-2-kg&auth=password",
        disconnected: false,
        reconnectPending: false,
      }),
    });
    expect(ids(items).slice(-7)).toEqual([
      "copy-path",
      "copy-project-path",
      "archive",
      "edit-ssh",
      "reconnect",
      "disconnect",
      "delete",
    ]);
    const archive = items.findIndex((item) => item.id === "archive");
    expect(items.slice(archive + 1).map((item) => item.id)).toEqual([
      "separator-remote",
      "edit-ssh",
      "reconnect",
      "disconnect",
      "separator-delete",
      "delete",
    ]);
  });

  it("shows Connect alone above Delete when the workspace is disconnected", () => {
    const items = buildThreadContextMenuItems({
      thread,
      canEditRemoteWorkspace: true,
      remoteItems: buildRemoteTargetMenuItems({
        executionTargetId: "ssh:host=ice-2-kg&auth=password",
        disconnected: true,
        reconnectPending: false,
      }),
    });
    expect(ids(items).slice(-4)).toEqual(["archive", "edit-ssh", "connect", "delete"]);
    const archive = items.findIndex((item) => item.id === "archive");
    expect(items.slice(archive + 1).map((item) => item.id)).toEqual([
      "separator-remote",
      "edit-ssh",
      "connect",
      "separator-delete",
      "delete",
    ]);
  });

  it("adds no remote items for local threads", () => {
    const items = buildThreadContextMenuItems({ thread, remoteItems: [] });
    expect(items.find((item) => item.id === "generate-title")?.label).toBe("Generate title");
    expect(ids(items).slice(-2)).toEqual(["archive", "delete"]);
    expect(items.some((item) => item.id === "separator-remote")).toBe(false);
    expect(items.some((item) => item.id === "reconnect")).toBe(false);
    expect(items.some((item) => item.id === "edit-ssh")).toBe(false);
  });

  it("offers the elevator summary only when it says more than the title", () => {
    expect(resolveThreadElevatorSummary({ title: "A", elevatorSummary: "  A " })).toBeNull();
    expect(resolveThreadElevatorSummary({ title: "A", elevatorSummary: " More  detail " })).toBe(
      "More detail",
    );
  });

  it("omits Edit remote workspace when the project is not a resolved SSH workspace", () => {
    const items = buildThreadContextMenuItems({
      thread,
      remoteItems: buildRemoteTargetMenuItems({
        executionTargetId: "ssh:host=ice-2-kg&auth=password",
        disconnected: true,
        reconnectPending: false,
      }),
    });
    expect(items.some((item) => item.id === "edit-ssh")).toBe(false);
    expect(items.some((item) => item.id === "connect")).toBe(true);
  });
  it("offers Copy project path right after Copy path, disabled without a project path", () => {
    const withPath = buildThreadContextMenuItems({
      thread,
      remoteItems: [],
      projectPath: "/Users/me/DevWorld/bigbud",
    });
    const order = ids(withPath);
    expect(order.indexOf("copy-project-path")).toBe(order.indexOf("copy-path") + 1);
    expect(withPath.find((item) => item.id === "copy-project-path")).toMatchObject({
      label: "Copy project path",
      disabled: false,
    });
    for (const projectPath of [null, " "])
      expect(
        buildThreadContextMenuItems({ thread, remoteItems: [], projectPath }).find(
          (item) => item.id === "copy-project-path",
        )?.disabled,
      ).toBe(true);
    expect(
      buildThreadContextMenuItems({ thread, remoteItems: [] }).find(
        (item) => item.id === "copy-project-path",
      )?.disabled,
    ).toBe(true);
  });

  it("says Copy workspace path for remote workspaces, like the workspace menu", () => {
    const label = (isRemoteWorkspace?: boolean) =>
      buildThreadContextMenuItems({
        thread,
        remoteItems: [],
        projectPath: "/home/me/app",
        ...(isRemoteWorkspace === undefined ? {} : { isRemoteWorkspace }),
      }).find((item) => item.id === "copy-project-path")?.label;
    expect(label(true)).toBe("Copy workspace path");
    expect(label(false)).toBe("Copy project path");
    expect(label()).toBe("Copy project path");
  });
});
