import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
  mountHarness,
  project,
  resetApi,
  setApi,
  type CreateProject,
} from "./SidebarRemoteWorkspaceDialog.browser.support";

const hostsResult = {
  machineName: "macbook",
  hosts: [
    {
      alias: "CAESAR",
      sourcePath: "~/.ssh/config",
      line: 4,
      hostName: "10.0.0.9",
      user: "y-michael",
      port: "2200",
      identityFiles: ["~/.ssh/id_caesar", "~/.ssh/id_backup"],
    },
    { alias: "gpu-box", sourcePath: "~/.ssh/config", line: 9 },
  ],
  sources: [{ path: "~/.ssh/config", kind: "user", status: "loaded" }],
};

function baseApi(overrides: Partial<Parameters<typeof setApi>[0]> = {}) {
  setApi({
    show: vi.fn().mockResolvedValue("edit-ssh"),
    verifyExecutionTarget: vi.fn().mockResolvedValue({ message: "SSH verified" }),
    getProjectWorktreePaths: vi.fn().mockResolvedValue({ worktreePaths: [], truncated: false }),
    dispatchCommand: vi.fn().mockResolvedValue(undefined),
    listSshConfigHosts: vi.fn().mockResolvedValue(hostsResult),
    ...overrides,
  });
}

async function pickHost(alias: string) {
  await page.getByRole("button", { name: /^(Choose an SSH host|SSH host: )/u }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${alias}`, "u") }).click();
  await expect.element(page.getByRole("button", { name: `SSH host: ${alias}` })).toBeVisible();
}

const advanced = () => page.getByRole("button", { name: "Advanced", exact: true });

/** Asserts the elements appear in this document order. */
function expectDomOrder(elements: ReadonlyArray<Element>) {
  for (let index = 1; index < elements.length; index += 1) {
    const position = elements[index - 1]!.compareDocumentPosition(elements[index]!);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

describe("SidebarRemoteWorkspaceDialog — values from SSH config", () => {
  afterEach(() => resetApi());

  it("puts the SSH host before Display name, and manual mode keeps Display name first", async () => {
    baseApi();
    await using _ = await mountHarness();
    await page.getByRole("button", { name: "Open add dialog" }).click();
    await expect.element(page.getByRole("button", { name: "Choose an SSH host" })).toBeVisible();

    expectDomOrder([
      page.getByRole("group", { name: "Connection source" }).element(),
      page.getByRole("button", { name: "Choose an SSH host" }).element(),
      page.getByLabelText("Display name (defaults to host name)").element(),
      page.getByLabelText("Remote workspace path").element(),
      page.getByRole("group", { name: "Connection method" }).element(),
      advanced().element(),
    ]);

    await page.getByRole("button", { name: "Enter manually" }).click();
    expectDomOrder([
      page.getByLabelText("Display name (optional)").element(),
      page.getByLabelText("Host or IP").element(),
      page.getByLabelText("Remote workspace path").element(),
    ]);
  });

  it("prefills Display name from the alias until the user edits it", async () => {
    baseApi();
    await using _ = await mountHarness();
    await page.getByRole("button", { name: "Open add dialog" }).click();
    const displayName = page.getByLabelText("Display name (defaults to host name)");

    await pickHost("CAESAR");
    await expect.element(displayName).toHaveValue("CAESAR");
    await pickHost("gpu-box");
    await expect.element(displayName).toHaveValue("gpu-box");

    await displayName.fill("My box");
    await pickHost("CAESAR");
    await expect.element(displayName).toHaveValue("My box");
  });

  it("shows inherited User, Port and IdentityFile but saves none of them", async () => {
    const createProject = vi.fn<CreateProject>().mockResolvedValue({ ok: true });
    const verifyExecutionTarget = vi.fn().mockResolvedValue({ message: "SSH verified" });
    baseApi({ verifyExecutionTarget });
    await using _ = await mountHarness(createProject);
    await page.getByRole("button", { name: "Open add dialog" }).click();
    await pickHost("CAESAR");

    expect(page.getByRole("button", { name: /Advanced/u }).elements()).toHaveLength(1);
    await expect.element(advanced()).toHaveAttribute("aria-expanded", "false");
    await advanced().click();
    for (const group of ["Connection", "Authentication", "Where it runs"]) {
      await expect.element(page.getByRole("region", { name: group })).toBeVisible();
    }
    const username = page.getByLabelText("Username (from User)");
    await expect.element(username).toHaveValue("y-michael");
    await expect.element(username).toHaveAttribute("data-inherited", "ssh-config");
    await expect.element(page.getByLabelText("Port (from Port)")).toHaveValue("2200");
    await expect
      .element(page.getByLabelText("SSH key path (from IdentityFile)"))
      .toHaveValue("~/.ssh/id_caesar");
    await expect.element(page.getByText("From SSH config · +1 more from SSH config")).toBeVisible();
    await expect
      .element(page.getByRole("group", { name: "Authentication" }).getByRole("button").first())
      .toHaveAttribute("aria-pressed", "true");

    await page.getByLabelText("Remote workspace path").fill("/srv/app");
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    await vi.waitFor(() => expect(createProject).toHaveBeenCalledOnce());
    const target = "ssh:host=CAESAR&auth=ssh-key&transport=direct-ssh";
    expect(verifyExecutionTarget).toHaveBeenCalledWith({
      executionTargetId: target,
      cwd: "/srv/app",
    });
    expect(createProject).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceExecutionTargetId: target, title: "CAESAR" }),
    );
  });

  it("saves an edited Username as an override and keeps Advanced open", async () => {
    const createProject = vi.fn<CreateProject>().mockResolvedValue({ ok: true });
    baseApi();
    await using _ = await mountHarness(createProject);
    await page.getByRole("button", { name: "Open add dialog" }).click();
    await pickHost("CAESAR");
    await advanced().click();

    await page.getByLabelText("Username (from User)").fill("root");
    await expect.element(page.getByLabelText("Username", { exact: true })).toHaveValue("root");
    await expect.element(page.getByText(/Overrides y-michael from SSH config/u)).toBeVisible();
    await advanced().click();
    await expect.element(advanced()).toHaveAttribute("aria-expanded", "true");

    await page.getByLabelText("Remote workspace path").fill("/srv/app");
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    await vi.waitFor(() => expect(createProject).toHaveBeenCalledOnce());
    expect(createProject).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceExecutionTargetId: "ssh:host=CAESAR&user=root&auth=ssh-key&transport=direct-ssh",
      }),
    );
  });

  it("leaves Username empty with its placeholder when the config sets no User", async () => {
    baseApi();
    await using _ = await mountHarness();
    await page.getByRole("button", { name: "Open add dialog" }).click();
    await pickHost("gpu-box");
    await advanced().click();

    const username = page.getByLabelText("Username", { exact: true });
    await expect.element(username).toHaveValue("");
    await expect.element(username).toHaveAttribute("placeholder", "From SSH config");
    await expect.element(page.getByLabelText("SSH key path", { exact: true })).toHaveValue("");
  });

  it("keeps a saved name and opens Advanced for a saved override when editing", async () => {
    baseApi();
    await using _ = await mountHarness(undefined, {
      ...project,
      workspaceExecutionTargetId: "ssh:host=CAESAR&port=2222&auth=ssh-key&transport=direct-ssh",
    });
    await page.getByRole("button", { name: "Open project menu" }).click();
    // A saved override keeps the project in manual mode; switching shows it as an override.
    await page.getByRole("button", { name: "From SSH config" }).click();

    await expect.element(advanced()).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByLabelText("Port", { exact: true })).toHaveValue("2222");
    await expect.element(page.getByText(/Overrides 2200 from SSH config/u)).toBeVisible();
    await pickHost("gpu-box");
    await expect
      .element(page.getByLabelText("Display name (defaults to host name)"))
      .toHaveValue("Remote workspace");
  });
});
