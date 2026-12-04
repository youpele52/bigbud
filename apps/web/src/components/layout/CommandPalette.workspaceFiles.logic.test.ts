import { describe, expect, it } from "vitest";

import {
  isWholeMachineRoot,
  wholeMachineSearchNotice,
  wholeMachineSearchTimeout,
} from "./CommandPalette.workspaceFiles.logic";

describe("whole-machine palette search", () => {
  it("treats only the remote root as the whole machine", () => {
    expect(isWholeMachineRoot("/")).toBe(true);
    for (const root of ["/srv", "/home/me/", "", null, undefined])
      expect(isWholeMachineRoot(root)).toBe(false);
  });

  it("names the walk's time limit when a whole-machine search returns partial results", () => {
    expect(wholeMachineSearchNotice({ root: "/", truncated: true })).toBe(
      "Searching the whole machine (/) stops after 20 seconds, so results may be incomplete. Open a narrower folder to search all of it.",
    );
    expect(wholeMachineSearchNotice({ root: "/", truncated: false })).toBeNull();
    expect(wholeMachineSearchNotice({ root: "/srv", truncated: true })).toBeNull();
  });

  it("explains a whole-machine timeout neutrally and leaves other failures alone", () => {
    const expected =
      "Searching the whole machine (/) didn’t finish within 30 seconds. Open a narrower folder, such as your home folder, to search it.";
    for (const error of [
      "The remote workspace did not respond within 30 seconds.",
      "Failed to search workspace entries: Searching the whole machine (/) didn't finish in time. Choose a narrower folder to search.",
      "ssh -T box 'find .' timed out.",
    ])
      expect(wholeMachineSearchTimeout("/", error)).toBe(expected);
    expect(wholeMachineSearchTimeout("/", "Permission denied (publickey).")).toBeNull();
    expect(
      wholeMachineSearchTimeout("/srv", "The remote workspace did not respond within 30 seconds."),
    ).toBeNull();
    expect(wholeMachineSearchTimeout("/", null)).toBeNull();
  });
});
