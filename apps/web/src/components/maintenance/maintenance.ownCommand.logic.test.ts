import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { expect, it } from "vitest";
import {
  ownCommandForm,
  ownCommandProblems,
  saveCommandInput,
  toolLogoUrl,
  websiteAddress,
} from "./maintenance.ownCommand.logic";

it("completes a typed site and refuses anything but https", () => {
  expect(websiteAddress("example.com/docs")).toBe("https://example.com");
  expect(websiteAddress(" https://example.com ")).toBe("https://example.com");
  for (const value of ["http://example.com", "file:///x", "https://a:b@example.com", "word", ""])
    expect(websiteAddress(value)).toBeNull();
  expect(toolLogoUrl("https://example.com")).toBe("https://example.com/favicon.ico");
  expect(toolLogoUrl(null)).toBeNull();
});

it("starts a new tool with automatic updates on and sends only what was filled in", () => {
  const form = ownCommandForm(null);
  expect(form.automatic).toBe(true);
  expect(ownCommandProblems(form)).toMatchObject({
    name: expect.any(String),
    command: expect.any(String),
    website: null,
  });
  const filled = { ...form, name: " rg ", command: " brew upgrade rg " };
  expect(saveCommandInput(filled, null, 4)).toEqual({
    action: "saveCommand",
    revision: 4,
    installationId: null,
    name: "rg",
    command: "brew upgrade rg",
    program: null,
    website: null,
    automatic: true,
  });
});

it("keeps the saved consent when the tool itself cannot be read right now", () => {
  const program = {
    name: "rg",
    enabled: false,
    ownCommand: { command: "brew upgrade rg", program: "rg", website: null, automatic: true },
  } as MaintenanceProgram;
  expect(ownCommandForm(program).automatic).toBe(true);
});
