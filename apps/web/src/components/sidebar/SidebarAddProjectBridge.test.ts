import { describe, expect, it, vi } from "vitest";

import type { Project } from "../../models/types";
import {
  findLocalProjectForWorkspace,
  registerSidebarAddProjectHandlers,
  requestSidebarWorkspacePath,
} from "./SidebarAddProjectBridge";

const handlers = () => ({
  handleStartAddProject: vi.fn(),
  isFlowVisible: () => false,
  openWorkspacePath: vi.fn(),
});

describe("sidebar workspace requests", () => {
  it("delivers a folder requested before the sidebar registers, once", () => {
    requestSidebarWorkspacePath("/srv/early");
    requestSidebarWorkspacePath("/srv/latest");
    const first = handlers();
    const unregister = registerSidebarAddProjectHandlers(first);
    expect(first.openWorkspacePath).toHaveBeenCalledTimes(1);
    expect(first.openWorkspacePath).toHaveBeenCalledWith("/srv/latest");
    requestSidebarWorkspacePath("/srv/now");
    expect(first.openWorkspacePath).toHaveBeenLastCalledWith("/srv/now");
    unregister();
    const second = handlers();
    registerSidebarAddProjectHandlers(second)();
    expect(second.openWorkspacePath).not.toHaveBeenCalled();
  });

  it("finds the local project using the folder, ignoring a trailing slash", () => {
    const projects = [
      { id: "remote", cwd: "/srv/app", workspaceExecutionTargetId: "ssh:host=x" },
      { id: "local", cwd: "/srv/app/", workspaceExecutionTargetId: "local" },
      { id: "none", cwd: null },
    ] as unknown as Project[];
    expect(findLocalProjectForWorkspace(projects, "/srv/app")?.id).toBe("local");
    expect(findLocalProjectForWorkspace(projects, "/srv/other")).toBeUndefined();
  });
});
