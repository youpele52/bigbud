import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileWorkspaceKindIcon } from "./MobileWorkspaceKindIcon";

describe("MobileWorkspaceKindIcon", () => {
  it("shows the laptop for a local project", () => {
    const markup = renderToStaticMarkup(
      <MobileWorkspaceKindIcon workspaceExecutionTargetId="local" />,
    );
    expect(markup).toContain('data-workspace-kind="local"');
    expect(markup).toContain("lucide-laptop-minimal");
  });

  it("shows the cloud-server icon without a status dot for a remote workspace", () => {
    const markup = renderToStaticMarkup(
      <MobileWorkspaceKindIcon workspaceExecutionTargetId="ssh:me@vps.example" />,
    );
    expect(markup).toContain('data-workspace-kind="remote"');
    expect(markup).not.toContain("lucide-laptop-minimal");
    expect(markup).not.toMatch(/bg-(emerald|red|amber)-500/);
  });
});
