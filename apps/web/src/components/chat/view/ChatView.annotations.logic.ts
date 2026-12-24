import {
  isCodeAnnotationAttachment,
  isTerminalAnnotationAttachment,
  type ComposerAnnotationAttachment,
} from "../../../stores/composer";
import {
  isChatCitationAttachment,
  normalizeAnnotationComment,
  normalizeBrowserAnnotationElement,
  normalizeBrowserAnnotationPage,
  normalizeBrowserAnnotationViewport,
  type ComposerCodeAnnotationAttachment,
  type ComposerTerminalAnnotationAttachment,
} from "../../../stores/composer/types.annotation.store";
import { buildChatCitationPrompt } from "../../../lib/terminalContext.citations";
import { joinWorkspaceEntryPath } from "../../files/filesPanel.dnd";

const COMMENT_INSTRUCTION_LINE =
  "Use the selected content and the user's comment as context. If the comment asks for a change, make it. If it asks a question, answer it.";

const BROWSER_COMMENT_INSTRUCTION_LINE =
  "Use the attached screenshot and selected element metadata as context. If the comment asks for a change, make it. If it asks a question, answer it.";

const PDF_REGION_COMMENT_INSTRUCTION_LINE =
  "The attached screenshot is tightly cropped to the selected PDF region. Focus on that selected region first. Use the user's comment as context. If the comment asks for a change, make it. If it asks a question, answer it. Only use broader document context when it materially helps answer the user's question.";

export function buildCodeAnnotationPrompt(annotation: ComposerCodeAnnotationAttachment): string {
  const userInstruction = normalizeAnnotationComment(annotation.comment).trim();
  const normalizedInstruction = userInstruction || "(no instruction provided)";
  const lineLabel =
    annotation.selection.startLine === annotation.selection.endLine
      ? `Line: ${annotation.selection.startLine}`
      : `Lines: ${annotation.selection.startLine}-${annotation.selection.endLine}`;
  const closingLine =
    annotation.intent === "fix"
      ? "Use the selected code and user instruction to make the appropriate code change."
      : annotation.intent === "comment"
        ? COMMENT_INSTRUCTION_LINE
        : annotation.intent === "context"
          ? "Use the selected code as context when responding."
          : undefined;
  const fullPath = joinWorkspaceEntryPath(annotation.file.cwd, annotation.file.relativePath);
  const lines = [
    "Code annotation",
    "",
    "User instruction:",
    normalizedInstruction,
    "",
    "File:",
    ...(annotation.file.projectName ? [`Project: ${annotation.file.projectName}`] : []),
    `Workspace: ${annotation.file.cwd}`,
    `Path: ${annotation.file.relativePath}`,
    `Full path: ${fullPath}`,
    lineLabel,
    "",
    "Selected code:",
    "```",
    annotation.selection.text,
    "```",
  ];

  if (closingLine) {
    lines.push("", closingLine);
  }

  return lines.join("\n");
}

export function buildTerminalAnnotationPrompt(
  annotation: ComposerTerminalAnnotationAttachment,
): string {
  const userInstruction = normalizeAnnotationComment(annotation.comment).trim();
  const normalizedInstruction = userInstruction || "(no instruction provided)";
  const lineLabel =
    annotation.selection.startLine === annotation.selection.endLine
      ? `Line: ${annotation.selection.startLine}`
      : `Lines: ${annotation.selection.startLine}-${annotation.selection.endLine}`;
  const closingLine =
    annotation.intent === "fix"
      ? "Use the selected terminal output and user instruction to make the appropriate change."
      : annotation.intent === "comment"
        ? COMMENT_INSTRUCTION_LINE
        : annotation.intent === "context"
          ? "Use the selected terminal output as context when responding."
          : undefined;
  const lines = [
    "Terminal annotation",
    "",
    "User instruction:",
    normalizedInstruction,
    "",
    "Terminal:",
    `Label: ${annotation.terminal.terminalLabel}`,
    `ID: ${annotation.terminal.terminalId}`,
    lineLabel,
    "",
    "Selected output:",
    "```",
    annotation.selection.text,
    "```",
  ];

  if (closingLine) {
    lines.push("", closingLine);
  }

  return lines.join("\n");
}

export function buildBrowserAnnotationPrompt(annotation: ComposerAnnotationAttachment): string {
  if (isChatCitationAttachment(annotation)) {
    return buildChatCitationPrompt(annotation);
  }
  if (isCodeAnnotationAttachment(annotation)) {
    return buildCodeAnnotationPrompt(annotation);
  }
  if (isTerminalAnnotationAttachment(annotation)) {
    return buildTerminalAnnotationPrompt(annotation);
  }
  const element = normalizeBrowserAnnotationElement(annotation.element);
  const page = normalizeBrowserAnnotationPage(annotation.page);
  const viewport = normalizeBrowserAnnotationViewport(annotation.viewport);
  const { intent } = annotation;
  const rect = element.rect;
  const userInstruction = normalizeAnnotationComment(annotation.comment).trim();
  const normalizedInstruction = userInstruction || "(no instruction provided)";
  const isPdfRegion = element.tag === "pdf-region";

  const closingLine = isPdfRegion
    ? intent === "fix"
      ? "The attached screenshot is tightly cropped to the selected PDF region. Focus on that selected region first and make the appropriate code or content change only if the user asked for one. Only use broader document context when it materially helps answer the user's question."
      : intent === "comment"
        ? PDF_REGION_COMMENT_INSTRUCTION_LINE
        : intent === "context"
          ? "The attached screenshot is tightly cropped to the selected PDF region. Focus on that selected region first when responding. Only use broader document context when it materially helps answer the user's question."
          : "The attached screenshot is tightly cropped to the selected PDF region. Focus your answer on that selected region first. Only use broader document context when it materially helps answer the user's question."
    : intent === "fix"
      ? "Use the attached screenshot and selected element metadata to make the appropriate code change."
      : intent === "comment"
        ? BROWSER_COMMENT_INSTRUCTION_LINE
        : intent === "context"
          ? "Refer to the attached screenshot and selected element metadata when responding."
          : undefined;

  const lines = [
    "Browser annotation",
    "",
    "User instruction:",
    normalizedInstruction,
    "",
    "Page:",
    `Title: ${page.title}`,
    `URL: ${page.url}`,
    `Viewport: width=${viewport.width} height=${viewport.height} devicePixelRatio=${viewport.devicePixelRatio}`,
    "",
    "Selected element:",
    `Selector: ${element.selector}`,
    `Tag: ${element.tag}`,
    `Role: ${element.role}`,
    `Text: ${element.text}`,
    `Aria label: ${element.ariaLabel ?? ""}`,
    `Rect: x=${rect.x} y=${rect.y} width=${rect.width} height=${rect.height}`,
  ];

  if (closingLine) {
    lines.push("", closingLine);
  }

  return lines.join("\n");
}

export function appendAnnotationsToPrompt(
  prompt: string,
  annotations: ReadonlyArray<ComposerAnnotationAttachment>,
): string {
  if (annotations.length === 0) {
    return prompt;
  }
  const annotationText = annotations
    .map((annotation) => buildBrowserAnnotationPrompt(annotation))
    .join("\n\n---\n\n");
  const trimmedPrompt = prompt.trimEnd();
  return trimmedPrompt.length > 0 ? `${trimmedPrompt}\n\n${annotationText}` : annotationText;
}

export const appendBrowserAnnotationsToPrompt = appendAnnotationsToPrompt;
