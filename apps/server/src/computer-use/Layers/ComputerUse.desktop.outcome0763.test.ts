/**
 * 0.76.3 result vocabulary against bigbud's outcome mapping, using the
 * byte-identical upstream contract fixtures and the action-result schema in
 * `scripts/fixtures/cua-driver/0.76.3/`. Uncertainty must never become a
 * verified effect. Transport failures (malformed frames, timeouts, truncation)
 * are release-independent and covered by `CuaDriver.framing.test.ts`.
 */
import * as FS from "node:fs";

import { describe, expect, it } from "vitest";

import { toCallResult } from "./CuaDriver.results.ts";
import { actionOutcome, refusedActionMessage } from "./ComputerUse.desktop.outcome.ts";
import { mutationSummary } from "./ComputerUse.desktop.results.ts";

const fixtureUrl = (path: string) =>
  new URL(`../../../../../scripts/fixtures/cua-driver/0.76.3/${path}`, import.meta.url);
const readJson = (path: string) => JSON.parse(FS.readFileSync(fixtureUrl(path), "utf8")) as any;

const clickSchema = (
  readJson("contract-manifest.json").tools as Array<{
    name: string;
    success_output_schema: { properties: { effect: { enum: string[] } } };
  }>
).find((tool) => tool.name === "click")!.success_output_schema;

describe("0.76.3 contract fixtures", () => {
  it("throws on an isError refusal with the driver's message", () => {
    expect(() => toCallResult(readJson("contract-fixtures/tool-refusal.json").result)).toThrow(
      "Foreground delivery requires an explicit retry.",
    );
  });

  it("still treats the structured refusal as an error without the error flag", () => {
    const { structuredContent } = readJson("contract-fixtures/tool-refusal.json").result;
    expect(refusedActionMessage("click", structuredContent)).toBe(
      "Desktop tool 'click' was refused: foreground_required (Retry only after the model verifies background delivery failed.)",
    );
  });

  it("keeps image content and claims nothing for a session acknowledgement", () => {
    expect(
      toCallResult(readJson("contract-fixtures/image-result.json").result).content,
    ).toContainEqual({ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" });
    const session = toCallResult(readJson("contract-fixtures/session-success.json").result);
    expect(actionOutcome(session.structuredContent)).toBeUndefined();
  });
});

describe("0.76.3 action effects", () => {
  it("maps exactly the advertised effect vocabulary", () => {
    expect(clickSchema.properties.effect.enum).toEqual([
      "confirmed",
      "partial",
      "unverifiable",
      "suspected_noop",
      "refused",
    ]);
  });

  it.each([
    ["confirmed", "confirmed"],
    ["partial", "unverifiable"],
    ["unverifiable", "unverifiable"],
    ["suspected_noop", "suspected_noop"],
    ["something_new", undefined],
  ])("maps effect %s to %s", (effect, expected) => {
    expect(actionOutcome({ effect, route: "accessibility" })?.effect).toBe(expected);
  });

  it("reports a refused effect as an error, never a summary", () => {
    expect(
      refusedActionMessage("click", { effect: "refused", error: { code: "invalid_target" } }),
    ).toBe("Desktop tool 'click' was refused: invalid_target");
  });

  it.each(["not_committed", "unproven", "pending", true])(
    "never reports a %s write as a verified effect",
    (committed) => {
      const outcome = actionOutcome({
        effect: "confirmed",
        route: "dom",
        committed,
        verified: true,
      });
      expect(outcome).toEqual({ effect: "unverifiable" });
      expect(mutationSummary("type", "Notes", outcome)).toContain("could not be verified");
    },
  );

  it.each(["committed", null])("keeps a confirmation with committed %j", (committed) => {
    expect(actionOutcome({ effect: "confirmed", route: "accessibility", committed })).toEqual({
      effect: "confirmed",
    });
  });

  it.each([{ route: "accessibility" }, { summary: "Clicked." }, { committed: "committed" }, {}])(
    "turns an acknowledgement without an effect (%j) into no verification claim",
    (structured) => {
      const outcome = actionOutcome(structured);
      expect(outcome?.effect).toBeUndefined();
      expect(mutationSummary("click", "Notes", outcome)).toContain(
        "did not provide a verification outcome",
      );
    },
  );
});
