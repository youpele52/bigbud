import { expect, it } from "vitest";

import { mapMessage } from "./mappers.store";

it("keeps workspace item identity on persisted file attachments", () => {
  const workspaceItem = { kind: "kanban-card", id: "card-1", projectId: "project-1" } as const;
  const mapped = mapMessage({
    id: "m1",
    role: "user",
    text: "see card",
    attachments: [
      {
        type: "file",
        id: "f1",
        name: "Card.md",
        mimeType: "text/markdown",
        sizeBytes: 10,
        sourcePath: "/state/kanban/card-1.md",
        workspaceItem,
      },
    ],
    turnId: null,
    streaming: false,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  } as never);
  expect(mapped.attachments?.[0]).toMatchObject({ type: "file", workspaceItem });
});
