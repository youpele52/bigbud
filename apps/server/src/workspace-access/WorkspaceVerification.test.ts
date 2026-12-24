import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { fixture, supported } from "./WorkspaceDiscovery.test.helpers.ts";

supported.each(["__chats__", "project-a"])(
  "verifies a scoped proposed change without evaluating it from %s",
  async (home) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(
          fixture(home, "compare B and C but only fix C and verify C, do not edit B"),
          ({ discover, root, run, snapshot }) =>
            Effect.promise(async () => {
              const b = await discover("B"),
                c = await discover("C");
              const check = (name: string, success = true) =>
                run("destination_check", c.file, { check: name }, success);
              const marker = join(root, "forbidden");
              const source = `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)},'executed'); export const n: number = 1;`;
              await b.propose(source, false);
              await c.propose(source);
              expect(await check("proposal:typescript")).toMatchObject({
                valid: true,
                subject: "proposal",
                executed: false,
                proposalDigest: expect.any(String),
              });
              expect(await check("proposal:javascript")).toMatchObject({
                valid: false,
                executed: false,
              });
              await c.propose(
                `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)},'executed'); throw new Error('not executed');`,
              );
              expect(await check("proposal:javascript")).toMatchObject({
                valid: true,
                executed: false,
              });
              await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
              expect(await check("proposal:json")).toMatchObject({ validJson: false });
              expect(await check("proposal:shell", false)).toMatchObject({ status: "unavailable" });
              expect(await readFile(join(root, "B", "src", "editor.ts"), "utf8")).toBe("B");
              const original = join(root, "C", "src", "editor.ts");
              expect(await readFile(original, "utf8")).toBe("C");
              await writeFile(original, "changed externally");
              expect(await check("proposal:javascript", false)).toMatchObject({
                status: "proposal-unavailable",
              });
              expect((await snapshot()).activities.some((a) => a.status === "failed")).toBe(true);
            }),
        ),
      ).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
    );
  },
);

supported.each(["__chats__", "project-a"])(
  "links only a previously read, unchanged sibling and never executes either module from %s",
  async (home) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { run, root, state } = yield* fixture(home, "fix B and inspect C");
          const marker = join(root, "forbidden");
          const dir = join(root, "B");
          const file = join(dir, "value.ts");
          yield* Effect.promise(async () => {
            await writeFile(file, `export const value:number=1; throw new Error('never run');`);
            await writeFile(
              join(dir, "main.ts"),
              `import {value} from './value.ts'; export const n:number=value;`,
            );
            await writeFile(join(root, "C", "value.ts"), "export const value=3;");
          });
          yield* Effect.promise(async () => {
            const files = async (name: string) => {
              const id = state.references!.find((e) => e.name === name)!.workspace.destinationId;
              const list = await run("destination_list", id);
              return (leaf: string) => list.entries.find((e) => e.name === leaf)!.destinationId!;
            };
            const b = await files("B"),
              c = await files("C");
            const entry = b("main.ts"),
              dep = b("value.ts"),
              foreign = c("value.ts");
            const { version } = await run("destination_read", entry);
            const verify = (id: string, success = true, proposal = false) =>
              run(
                "destination_check",
                entry,
                { check: `${proposal ? "proposal:" : ""}link:${id}` },
                success,
                2,
              );
            await verify(dep, false);
            await run("destination_read", foreign);
            await verify(foreign, false);
            const imported = await run("destination_read", dep);
            expect(await verify(dep)).toMatchObject({
              staticLink: true,
              valid: true,
              executed: false,
              dependencyVersion: imported.version,
            });
            const propose = (replacement: string) =>
              run("destination_propose", entry, { replacement, expected: version });
            await propose("import {missing} from './value.ts';export const n=missing;");
            expect(await verify(dep, true, true)).toMatchObject({
              staticLink: true,
              valid: false,
              subject: "proposal",
              executed: false,
            });
            await propose(
              `import {value} from './value.ts';import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'executed');`,
            );
            await verify(dep, false, true);
            await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
            await writeFile(file, "export const value=42");
            await verify(dep, false);
          });
        }),
      ).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
    );
  },
);
