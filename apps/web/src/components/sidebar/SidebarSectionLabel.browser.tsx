import "~/index.css";
import { useState } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { SidebarSectionLabel } from "./SidebarSectionLabel";

function SectionControls({ heading, label }: { heading: string; label: string }) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  return (
    <SidebarSectionLabel
      isExpanded
      onExpandedChange={() => {}}
      actions={
        <button
          aria-label={`${heading} ${label}`}
          data-popup-open={isMenuOpen ? "" : undefined}
          onClick={() => setIsMenuOpen((open) => !open)}
          type="button"
        >
          {label}
        </button>
      }
    >
      {heading}
    </SidebarSectionLabel>
  );
}

it("reveals section controls on hover, focus, open menu, and touch-capable layouts", async () => {
  const screen = await render(
    <>
      <SectionControls heading="Chats" label="sort and create" />
      <SectionControls heading="Projects" label="sort and add" />
      <SectionControls heading="Remote Workspaces" label="sort and add" />
      <button type="button">Elsewhere</button>
    </>,
  );

  const controls = [
    screen.getByRole("button", { name: "Chats sort and create" }),
    screen.getByRole("button", { name: "Projects sort and add" }),
    screen.getByRole("button", { name: "Remote Workspaces sort and add" }),
  ];
  const headings = ["Chats", "Projects", "Remote Workspaces"];

  for (const [index, control] of controls.entries()) {
    const controlElement = control.element();
    const header = controlElement.closest("[data-slot='sidebar-section-label']");
    const actions = controlElement.closest("[data-slot='sidebar-section-actions']");
    expect(header).not.toBeNull();
    expect(actions).not.toBeNull();
    await expect.poll(() => getComputedStyle(actions!).opacity).toBe("0");
    await expect.element(screen.getByText(headings[index]!, { exact: true })).toBeInTheDocument();

    await control.hover();
    await expect.poll(() => getComputedStyle(actions!).opacity).toBe("1");

    await screen.getByRole("button", { name: "Elsewhere" }).click();
    await expect.poll(() => getComputedStyle(actions!).opacity).toBe("0");

    control.element().focus();
    await expect.poll(() => getComputedStyle(actions!).opacity).toBe("1");
    await control.click();
    await screen.getByRole("button", { name: "Elsewhere" }).click();
    await expect.poll(() => getComputedStyle(actions!).opacity).toBe("1");
  }

  const lastControl = controls[controls.length - 1]!;
  await lastControl.click();
  await screen.getByRole("button", { name: "Elsewhere" }).click();
  const lastActions = lastControl.element().closest("[data-slot='sidebar-section-actions']")!;
  await expect.poll(() => getComputedStyle(lastActions).opacity).toBe("0");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.poll(() => getComputedStyle(lastActions).opacity).toBe("1");

  expect(
    controls[0]!.element().closest("[data-slot='sidebar-section-actions']")!.className,
  ).toContain("[@media(hover:none)]:opacity-100");
});
