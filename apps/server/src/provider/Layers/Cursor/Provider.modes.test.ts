import { describe, expect, it } from "vitest";

import { cursorModeGroup } from "./Provider.modes.ts";

describe("cursorModeGroup", () => {
  it("classifies Grok Build's `default` mode like the legacy `agent` mode", () => {
    // The modes agent-host 2.0.25 advertised on `session/new` in the live qualification run.
    const group = cursorModeGroup({
      currentModeId: "default",
      availableModes: [
        { id: "default", name: "Agent", description: "Full agent capabilities with tool access" },
        { id: "plan", name: "Plan", description: "Read-only planning before implementation" },
        { id: "ask", name: "Ask", description: "Q&A mode - no edits or command execution" },
      ],
    });
    const byId = new Map(group.options.map((option) => [option.id, option]));
    expect(byId.get("default")).toMatchObject({
      isDefault: true,
      grantsAccess: "full-access",
      requiresAccess: "auto-accept-edits",
    });
    expect(byId.get("plan")).toMatchObject({ interaction: "plan" });
    expect(byId.get("ask")).toMatchObject({ requiresAccess: "approval-required" });
  });
});
