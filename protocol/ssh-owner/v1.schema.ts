import { readdirSync, readFileSync } from "node:fs";

/** The envelope files first, so a first-match lookup finds Frame, Request and Reply. */
const FIRST = ["v1.proto", "v1.reply.proto", "v1.errors.proto"];

/**
 * Every `v1*.proto` schema file of the owner protocol, joined (v1.proto imports the rest;
 * Reply, ErrorCode and other top-level messages moved to their own files in the E4c split).
 * Comments are kept; callers strip them as they need.
 */
export function readOwnerSchema(): string {
  const directory = new URL(".", import.meta.url);
  const rest = readdirSync(directory)
    .filter((name) => /^v1(\.[a-z_]+)?\.proto$/.test(name) && !FIRST.includes(name))
    .toSorted();
  return [...FIRST, ...rest]
    .map((name) => readFileSync(new URL(name, directory), "utf8"))
    .join("\n");
}
