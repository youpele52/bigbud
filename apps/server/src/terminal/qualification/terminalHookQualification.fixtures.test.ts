import { describe, expect, it } from "vitest";
import { terminalHookQualificationFixtures } from "./terminalHookQualification.fixtures.ts";

const fixtureIds = terminalHookQualificationFixtures.map(({ id }) => id);

describe("synthetic terminal hook qualification fixtures", () => {
  it("covers the documented remaining candidate families without elevating evidence", () => {
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
    expect(
      terminalHookQualificationFixtures.every(({ evidence }) => evidence === "synthetic-only"),
    ).toBe(true);
    expect(terminalHookQualificationFixtures.map(({ provider }) => provider)).toContain("codex");
    expect(terminalHookQualificationFixtures.map(({ provider }) => provider)).toContain("copilot");
    expect(terminalHookQualificationFixtures.map(({ provider }) => provider)).toContain("opencode");

    for (const provider of ["codex", "copilot", "opencode"] as const) {
      const fixtures = terminalHookQualificationFixtures.filter(
        (fixture) => fixture.provider === provider,
      );
      expect(fixtures.length, provider).toBeGreaterThan(0);
      for (const fixture of fixtures) {
        expect(fixture.expectedObservation.length).toBeGreaterThan(0);
        expect(fixture.mustNotInfer).toContain(
          "native trust acceptance or production adapter eligibility",
        );
      }
    }
  });

  it("keeps documented Copilot alias dialects distinct", () => {
    const camel = terminalHookQualificationFixtures.find(
      ({ id }) => id === "copilot-camel-case-prompt",
    );
    const pascal = terminalHookQualificationFixtures.find(
      ({ id }) => id === "copilot-pascal-alias",
    );

    expect(camel?.candidate).toBe("userPromptSubmitted");
    expect(camel?.payload).toHaveProperty("sessionId");
    expect(pascal?.candidate).toBe("UserPromptSubmitted");
    expect(pascal?.payload).toHaveProperty("session_id");
    expect(camel?.payload).not.toHaveProperty("session_id");
    expect(pascal?.payload).not.toHaveProperty("sessionId");
  });

  it("does not turn a Codex permission request into visible approval evidence", () => {
    const permission = terminalHookQualificationFixtures.find(
      ({ id }) => id === "codex-permission-request",
    );
    expect(permission?.mustNotInfer).toContain(
      "that an approval prompt became visible or was approved",
    );
  });

  it("keeps OpenCode root selection and volatile stream limitations explicit", () => {
    const binding = terminalHookQualificationFixtures.find(
      ({ id }) => id === "opencode-selected-root-binding",
    );
    const stream = terminalHookQualificationFixtures.find(
      ({ id }) => id === "opencode-volatile-stream-snapshot",
    );
    expect(binding?.mustNotInfer).toContain(
      "which root is selected from working directory or first event",
    );
    expect(stream?.mustNotInfer).toContain(
      "an event-only stream is authoritative across gaps or reconnects",
    );
  });
});
