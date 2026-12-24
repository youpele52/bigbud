import { expect, it } from "vitest";

import { mapMessage } from "./mappers.store";

it("maps a project reference explicitly instead of treating it as an image", () => {
  const mapped = mapMessage({
    id: "m1",
    role: "user",
    text: "work in this project",
    attachments: [
      {
        type: "project",
        id: "p1",
        name: "Harness Sync",
        mimeType: "application/x-bigbud-project-reference",
        sizeBytes: 0,
        projectId: "project-harness",
        title: "Harness Sync",
      },
    ],
    turnId: null,
    streaming: false,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
  } as never);
  expect(mapped.attachments).toEqual([
    {
      type: "project",
      id: "p1",
      name: "Harness Sync",
      mimeType: "application/x-bigbud-project-reference",
      sizeBytes: 0,
      projectId: "project-harness",
      title: "Harness Sync",
    },
  ]);
  expect(mapped.attachments?.[0]).not.toHaveProperty("previewUrl");
});
