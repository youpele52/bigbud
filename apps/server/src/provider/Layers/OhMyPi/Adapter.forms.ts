import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { validUserInputAnswer } from "@bigbud/shared/providerUserInput";
import { parseFragment, defaultTreeAdapter as tree, type DefaultTreeAdapterMap } from "parse5";

type Element = DefaultTreeAdapterMap["element"];
const supported = new Set([
  "form",
  "fieldset",
  "legend",
  "label",
  "div",
  "p",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "br",
  "small",
  "code",
  "input",
  "textarea",
  "select",
  "option",
]);
const attributes = new Set([
  "name",
  "id",
  "for",
  "aria-label",
  "placeholder",
  "type",
  "value",
  "required",
  "multiple",
  "checked",
  "selected",
  "min",
  "max",
  "minlength",
  "maxlength",
  "rows",
  "cols",
  "class",
]);
const controls = new Set(["input", "textarea", "select"]);
const attr = (node: Element, key: string) => node.attrs.find((a) => a.name === key)?.value;
function text(node: Element): string {
  return node.childNodes
    .map((child) =>
      tree.isTextNode(child)
        ? child.value
        : tree.isElementNode(child) && !controls.has(child.tagName)
          ? text(child)
          : "",
    )
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
}
function surrounding(node: Element, tag: string): Element | undefined {
  let parent = node.parentNode;
  while (parent && tree.isElementNode(parent)) {
    if (parent.tagName === tag) return parent;
    parent = parent.parentNode;
  }
  return undefined;
}
function kind(node: Element) {
  return node.tagName === "input" ? (attr(node, "type") ?? "text").toLowerCase() : node.tagName;
}

// Parse inert data only. Never return markup, resolve URLs, execute patterns or submit defaults.
// Reject an entire unsupported form rather than silently dropping a field from the user's answer.
export function formQuestions(html: unknown): UserInputQuestion[] {
  if (typeof html !== "string" || html.length > 32768) return [];
  let invalid = false;
  const fragment = parseFragment(html, {
    onParseError: () => {
      invalid = true;
    },
  });
  const roots = fragment.childNodes.filter((node) => !tree.isTextNode(node) || node.value.trim());
  const root = roots[0];
  if (
    invalid ||
    roots.length !== 1 ||
    !root ||
    !tree.isElementNode(root) ||
    root.tagName !== "form"
  )
    return [];
  const fields = new Map<string, Element[]>();
  const labels = new Map<string, string>();
  const ids = new Set<string>();
  let count = 0;
  function visit(node: Element, depth: number): boolean {
    if (
      depth > 20 ||
      ++count > 512 ||
      !supported.has(node.tagName) ||
      node.attrs.some((a) => !attributes.has(a.name))
    )
      return false;
    const id = attr(node, "id");
    if (id) {
      if (ids.has(id)) return false;
      ids.add(id);
    }
    if (controls.has(node.tagName)) {
      const name = attr(node, "name");
      if (
        !name ||
        name !== name.trim() ||
        name.length > 128 ||
        name in Object.prototype ||
        /[\p{Cc}\p{Cf}]/u.test(name)
      )
        return false;
      const group = fields.get(name) ?? [];
      group.push(node);
      fields.set(name, group);
      if (group.length > 64 || fields.size > 24) return false;
    }
    for (const child of node.childNodes)
      if (tree.isElementNode(child) && !visit(child, depth + 1)) return false;
    const target = attr(node, "for");
    if (node.tagName === "label" && target) labels.set(target, text(node));
    return true;
  }
  if (!visit(root, 0)) return [];
  function label(node: Element) {
    const container = surrounding(node, "label");
    return (
      labels.get(attr(node, "id") ?? "") ||
      attr(node, "aria-label")?.trim() ||
      (container && text(container)) ||
      ""
    );
  }
  const questions: UserInputQuestion[] = [];
  for (const [id, nodes] of fields) {
    const first = nodes[0]!;
    const type = kind(first);
    const choices = type === "checkbox" || type === "radio";
    if (nodes.some((node) => kind(node) !== type) || (!choices && nodes.length > 1)) return [];
    const required = nodes.some((node) => attr(node, "required") !== undefined);
    const fieldset = surrounding(first, "fieldset");
    const legend = fieldset?.childNodes
      .filter(tree.isElementNode)
      .find((n) => n.tagName === "legend");
    const title =
      (legend && text(legend)) ||
      (!choices && label(first)) ||
      attr(first, "placeholder")?.trim() ||
      id;
    const base = { id, header: title, question: title };
    if (choices || type === "select") {
      const entries = choices ? nodes : first.childNodes.filter(tree.isElementNode);
      if (!entries.length || entries.length > 64) return [];
      const options = [];
      const seen = new Set<string>();
      for (const entry of entries) {
        if (!choices && entry.tagName !== "option") return [];
        const caption = choices ? label(entry) : text(entry);
        const value = attr(entry, "value") ?? (choices ? "on" : caption);
        if (!value || value !== value.trim() || seen.has(value)) return [];
        seen.add(value);
        options.push({ id: value, label: caption || value, description: value });
      }
      const multiSelect =
        entries.length > 1 &&
        (type === "checkbox" || (type === "select" && attr(first, "multiple") !== undefined));
      questions.push({
        ...base,
        options,
        multiSelect,
        field: { type: multiSelect ? "multiselect" : "string", required, allowCustom: false },
      });
    } else {
      if (!["text", "textarea", "number", "email", "url"].includes(type)) return [];
      const number = type === "number";
      const bounds: Record<string, number> = {};
      for (const key of ["min", "max"]) {
        const raw = attr(first, number ? key : `${key}length`);
        if (raw === undefined) continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || (!number && (!Number.isInteger(n) || n < 0 || n > 24000)))
          return [];
        bounds[number ? `${key}imum` : `${key}Length`] = n;
      }
      questions.push({
        ...base,
        options: [],
        multiSelect: false,
        field: {
          type: number ? "number" : "string",
          required,
          allowCustom: true,
          ...bounds,
          ...(type === "email"
            ? { format: "email" as const }
            : type === "url"
              ? { format: "uri" as const }
              : {}),
        },
      });
    }
  }
  return questions;
}

export function formResponse(
  questions: readonly UserInputQuestion[],
  answers: Readonly<Record<string, unknown>>,
) {
  const data: Record<string, string | string[] | number> = Object.create(null);
  for (const question of questions) {
    const raw = answers[question.id];
    if (raw == null || (raw === "" && !question.field?.required)) {
      if (question.field?.required) throw new Error("Missing required oh-my-pi answer.");
      continue;
    }
    if (!validUserInputAnswer(question, raw)) throw new Error("Invalid oh-my-pi form answer.");
    if (question.field?.type === "number") data[question.id] = Number(raw);
    else if (typeof raw === "string") data[question.id] = raw;
    else if (Array.isArray(raw)) data[question.id] = [...new Set<string>(raw)];
  }
  return { data };
}
