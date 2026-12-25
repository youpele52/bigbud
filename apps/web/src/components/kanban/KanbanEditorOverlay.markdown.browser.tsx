import "../../index.css";

import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { stubMarkdownFormattingBridge } from "../../lib/markdownEditors.browser-helpers";
import { KanbanEditorOverlay } from "./KanbanEditorOverlay";

afterEach(() => vi.unstubAllGlobals());

let latest = "";

function Harness() {
  const [content, setContent] = useState("buy milk");
  latest = content;
  return (
    <KanbanEditorOverlay
      content={content}
      cwd={undefined}
      error={null}
      mode="edit"
      saving={false}
      selectedStatus="todo"
      title="Example"
      onCancel={() => {}}
      onContentChange={setContent}
      onDelete={null}
      onSave={async () => {}}
      onStatusChange={() => {}}
      onTitleChange={() => {}}
    />
  );
}

it("formats the task text but not its title", async () => {
  const menu = stubMarkdownFormattingBridge();
  await render(<Harness />);
  const [title, content] = page.getByRole("textbox").elements() as HTMLTextAreaElement[];
  expect(menu.rightClick(title!)).toBeNull();
  expect(menu.rightClick(content!)?.document?.canAnnotate).toBe(false);
  menu.choose("tasks");
  await vi.waitFor(() => expect(latest).toBe("- [ ] buy milk"));
  expect(menu.rightClick(content!)?.document?.taskToggle).toBe("tick");
  menu.choose("toggle-tasks-done");
  await vi.waitFor(() => expect(latest).toBe("- [x] buy milk"));
});
