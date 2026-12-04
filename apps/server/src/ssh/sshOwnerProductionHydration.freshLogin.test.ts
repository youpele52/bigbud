import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it } from "vitest";

import { readSshOwnerFreshLoginHydrationSnapshot } from "./sshOwnerProductionHydration.ts";

describe("fresh-login owner reconciliation snapshot", () => {
  it("reuses disconnect and alias state without reading any legacy pane or retirement rows", async () => {
    const statements: string[] = [];
    const sql = ((strings: TemplateStringsArray) => {
      statements.push(strings.join(" "));
      return Effect.succeed([]);
    }) as unknown as SqlClient.SqlClient;

    const snapshot = await Effect.runPromise(readSshOwnerFreshLoginHydrationSnapshot(sql, "scope"));
    expect(snapshot).toMatchObject({
      durableDisconnects: [],
      aliasDescriptorBindings: [],
      retirementMirror: [],
      paneBindings: [],
    });
    expect(statements.some((statement) => statement.includes("direct_shell_launch_owners"))).toBe(
      false,
    );
    expect(statements.some((statement) => statement.includes("ssh_owner_retirement"))).toBe(false);
    expect(
      statements.some((statement) => statement.includes("remote_execution_target_disconnects")),
    ).toBe(true);
    expect(
      statements.some((statement) => statement.includes("ssh_alias_descriptor_bindings")),
    ).toBe(true);
  });
});
