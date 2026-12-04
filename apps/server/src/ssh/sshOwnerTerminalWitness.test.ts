import { describe, expect, it } from "vitest";

import {
  LOGIN_PTY_WITNESS,
  makeTerminalWitnessFilter,
  WITNESS_SCAN_LIMIT,
} from "./sshOwnerTerminalWitness.ts";

const run = (chunks: readonly string[]) => {
  const filter = makeTerminalWitnessFilter();
  return chunks.map((chunk) => filter.push(chunk)).join("") + filter.flush();
};

/** Every way to cut `text` into two chunks. */
const everySplit = (text: string) =>
  Array.from({ length: text.length + 1 }, (_, at) => [text.slice(0, at), text.slice(at)]);

describe("login PTY witness filter", () => {
  const stream = `Warning: added host key\r\n${LOGIN_PTY_WITNESS} 935589\r\nWelcome\r\n$ `;
  const shown = "Warning: added host key\r\nWelcome\r\n$ ";

  it("drops exactly the witness line and keeps everything else in order", () => {
    expect(run([stream])).toBe(shown);
    expect(run([`${LOGIN_PTY_WITNESS} 42\n$ `])).toBe("$ ");
  });

  it("drops the witness however the stream is split into chunks", () => {
    for (const chunks of everySplit(stream)) expect(run(chunks)).toBe(shown);
    // One character per chunk.
    expect(run([...stream])).toBe(shown);
  });

  it("drops only the first witness line", () => {
    const twice = `${LOGIN_PTY_WITNESS} 7\r\necho ${LOGIN_PTY_WITNESS} 8\r\n${LOGIN_PTY_WITNESS} 9\r\n`;
    expect(run([twice])).toBe(`echo ${LOGIN_PTY_WITNESS} 8\r\n${LOGIN_PTY_WITNESS} 9\r\n`);
  });

  it("keeps lines that only resemble the witness", () => {
    for (const line of [
      `${LOGIN_PTY_WITNESS}\r\n`,
      `${LOGIN_PTY_WITNESS} \r\n`,
      `${LOGIN_PTY_WITNESS} 12a\r\n`,
      `${LOGIN_PTY_WITNESS} 12345678901\r\n`,
      `x${LOGIN_PTY_WITNESS} 42\r\n`,
    ])
      expect(run([line])).toBe(line);
  });

  it("does not match the witness in the middle of a line split across chunks", () => {
    expect(run(["prompt> ", `${LOGIN_PTY_WITNESS} 4\r\n`])).toBe(
      `prompt> ${LOGIN_PTY_WITNESS} 4\r\n`,
    );
  });

  it("releases a held prefix at the end of the stream", () => {
    expect(run(["BIGBUD_SSH_OWNER_LOG"])).toBe("BIGBUD_SSH_OWNER_LOG");
  });

  it("stops scanning after the launch prefix", () => {
    const filler = `${"x".repeat(79)}\n`.repeat(Math.ceil(WITNESS_SCAN_LIMIT / 80) + 1);
    const late = `${LOGIN_PTY_WITNESS} 5\n`;
    expect(run([filler, late])).toBe(filler + late);
  });
});
