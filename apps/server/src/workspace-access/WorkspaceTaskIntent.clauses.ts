import type { WorkspaceClause, WorkspaceTargetSpan } from "./WorkspaceTaskIntent.ts";

// A separator is only meaningful outside a quoted literal and before a complete
// imperative. In particular, keep the two operands of "compare B and C" together.
const boundary =
  /[,;] *(?:(?:and then|and|then|but) )?|\s+(?:and then|and|then|but) (?=(?:please )?(?:only )?(?:read|inspect|review|verify|check|investigate|look at|search|list|compare|edit|fix|update|change|modify|patch|create|copy|move|do not|don['’]t|never) )/giu;
const restriction = /^(?:do not|don['’]t|never) (?:edit|change|modify|update|fix|write to) (.+)$/iu;
const write = (c: WorkspaceClause) => c.action === "edit" || c.action === "create";
const same = (a: WorkspaceTargetSpan, b: WorkspaceTargetSpan) =>
  a.literal === b.literal &&
  a.host === b.host &&
  a.worktreePath === b.worktreePath &&
  a.relative === b.relative &&
  a.folder === b.folder;

export function workspaceClauses(
  body: string,
  offset: number,
  parse: (source: string, start: number) => WorkspaceClause | undefined,
  target: (name: string, start: number) => WorkspaceTargetSpan | undefined,
) {
  const clauses: WorkspaceClause[] = [];
  const excluded: WorkspaceTargetSpan[] = [];
  let only: WorkspaceClause | undefined;
  let cursor = 0;
  let quoted = false;
  let inspected = 0;
  function consume(end: number) {
    const raw = body.slice(cursor, end);
    const source = raw.trim();
    if (!source || clauses.length + excluded.length >= 8) return false;
    const start = offset + cursor + raw.indexOf(source);
    const negative = restriction.exec(source)?.[1];
    if (negative) {
      const span = target(negative, start + source.length - negative.length);
      if (!span) return false;
      excluded.push(span);
      return true;
    }
    const verb = source.replace(
      /^only (?=(?:read|inspect|review|edit|fix|update|change|modify|patch) )/iu,
      "",
    );
    const clause = parse(verb, start + source.length - verb.length);
    if (!clause) return false;
    if (write(clause) && (verb !== source || / only$/iu.test(source))) only = clause;
    clauses.push(
      clause.action === "inspect" && (verb !== source || / only$/iu.test(source))
        ? { ...clause, readOnly: true }
        : clause,
    );
    return true;
  }
  for (const split of body.matchAll(boundary)) {
    const end = split.index;
    for (; inspected < end; inspected++) if (body[inspected] === '"') quoted = !quoted;
    if (quoted) continue;
    if (
      /^and /iu.test(split[0].trimStart()) &&
      /^(?:(?:could|can|would) you )?(?:please )?go to /iu.test(body.slice(cursor, end).trim()) &&
      !/ and /iu.test(body.slice(cursor, end))
    )
      continue;
    if (!consume(end)) return;
    cursor = end + split[0].length;
  }
  if (!consume(body.length) || !clauses.length) return;
  if (only && clauses.some((c) => write(c) && c !== only)) return "conflict";
  if (
    excluded.length &&
    clauses.some((c) => c.workers || c.action === "copy" || c.action === "move")
  )
    return "conflict";
  // Subtract only from an explicitly authorized inspection. Negative-only
  // mentions must never resolve/probe another path or become a grant. Split
  // comparisons so the positive operand remains independently editable.
  for (const denied of excluded) {
    let matched = false;
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i]!;
      if (clause.action !== "inspect") continue;
      if (!clause.targets.some((t) => same(t, denied))) continue;
      matched = true;
      clauses.splice(
        i,
        1,
        ...clause.targets.map((t) =>
          Object.assign({}, clause, {
            targets: [t],
            readOnly: clause.readOnly || same(t, denied),
          }),
        ),
      );
    }
    if (!matched || clauses.length > 8) return "conflict";
  }
  return clauses;
}
