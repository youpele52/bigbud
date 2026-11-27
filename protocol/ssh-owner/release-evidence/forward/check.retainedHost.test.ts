import { describe, expect, it } from "vitest";
import { checkForwardBoundary } from "./check.ts";

import { fixture, hash } from "./check.fixture.ts";

/** Finding 7: A's terminal host survives A's drain and B adopts it for local panes. */
function retained(leases: string[] = ["lease-1", "lease-2"]) {
  const base = fixture();
  const host = { instance: "a-host", imageSha256: hash("8") };
  base.plan.aInventory.push({
    component: "terminal-host",
    role: "retained-host",
    process: host,
    dbHolder: false,
  });
  const acknowledged = {
    component: "terminal-host",
    host: { ...host },
    status: "acknowledged-retirement",
    inventorySeq: 26,
    sshLeases: leases,
    retireSeq: leases.length ? 27 : null,
    retiredLeases: leases.toReversed(),
    adoption: { seq: 28, adopter: "b-backend" },
  };
  return { ...base, acknowledged };
}

const check = (input: ReturnType<typeof retained>) =>
  checkForwardBoundary(input.plan, {
    ...input.observations,
    retirements: [...input.observations.retirements, input.acknowledged],
  });

describe("acknowledged retirement of a retained terminal host", () => {
  it.each([[["lease-1", "lease-2"]], [[]]])(
    "conforms when B adopts only after retireSshSpawn confirmed leases %j",
    (leases) => {
      expect(check(retained(leases))).toMatchObject({
        status: "forward-boundary-observations-conform",
        retiredProcesses: 4,
      });
    },
  );

  it("fails adoption without a confirmed retirement of every managed-SSH lease", () => {
    for (const mutate of [
      (r: ReturnType<typeof retained>) => (r.acknowledged.retireSeq = null),
      (r: ReturnType<typeof retained>) => (r.acknowledged.retiredLeases = ["lease-1"]),
      (r: ReturnType<typeof retained>) => (r.acknowledged.retireSeq = 25),
    ]) {
      const input = retained();
      mutate(input);
      expect(() => check(input)).toThrow(/without confirmed SSH-spawn retirement/);
    }
    const empty = retained([]);
    empty.acknowledged.retireSeq = 27;
    expect(() => check(empty)).toThrow(/without confirmed SSH-spawn retirement/);
  });

  it("fails an adoption before retirement, by another process, or after the capture", () => {
    for (const mutate of [
      (r: ReturnType<typeof retained>) => (r.acknowledged.adoption.seq = 27),
      (r: ReturnType<typeof retained>) => (r.acknowledged.adoption.adopter = "b-owner"),
      (r: ReturnType<typeof retained>) => (r.acknowledged.adoption.seq = 31),
      (r: ReturnType<typeof retained>) => (r.acknowledged.inventorySeq = 7),
    ]) {
      const input = retained();
      mutate(input);
      expect(() => check(input)).toThrow(/out of order or not by the B writer/);
    }
  });

  it("refuses acknowledgement for any other A process and a missing or DB-holding host", () => {
    const launcher = retained();
    launcher.acknowledged.component = "detached";
    launcher.acknowledged.host = { instance: "a-terminal", imageSha256: hash("4") };
    launcher.observations.retirements = launcher.observations.retirements.filter(
      ({ component }) => component !== "detached",
    );
    expect(() => check(launcher)).toThrow(/not for a frozen retained terminal host/);

    const missing = retained();
    expect(() => checkForwardBoundary(missing.plan, missing.observations)).toThrow(
      /Missing A retirement coverage/,
    );

    const holder = retained();
    holder.plan.aInventory.at(-1)!.dbHolder = true;
    expect(() => check(holder)).toThrow(/cannot hold the DB/);
  });
});
