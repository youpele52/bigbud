import "~/index.css";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { SshErrorDetailsDisclosure } from "./SshErrorDetails";

it("renders no Details box (no lone copy button) when the raw SSH output is blank", async () => {
  const screen = await render(
    <SshErrorDetailsDisclosure details={{ raw: "\n  \u001b[0m\n" }} defaultOpen />,
  );
  try {
    expect(document.querySelector('[data-testid="ssh-error-details"]')).toBeNull();
    expect(document.querySelector('[title="Copy details"]')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it("shows the sanitized SSH output when there is some", async () => {
  const screen = await render(
    <SshErrorDetailsDisclosure details={{ raw: "  ssh: connect timed out \n" }} defaultOpen />,
  );
  try {
    await expect.element(screen.getByText("ssh: connect timed out")).toBeVisible();
  } finally {
    await screen.unmount();
  }
});
