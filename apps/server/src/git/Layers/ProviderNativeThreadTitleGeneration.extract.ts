function extractStructuredString(value: unknown, key: "title" | "summary"): string | null {
  if (typeof value !== "object" || value === null || !(key in value)) return null;
  const extracted = (value as Record<"title" | "summary", unknown>)[key];
  return typeof extracted === "string" ? extracted : null;
}

function extractValueFromTextCandidate(text: string, key: "title" | "summary"): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;
  try {
    return extractStructuredString(JSON.parse(candidate), key);
  } catch {
    // Fall through to loose parsing for quasi-JSON responses.
  }
  const quotedMatch = candidate.match(new RegExp(`['"]?${key}['"]?\\s*:\\s*['"]([^'"]+)['"]`, "i"));
  if (quotedMatch?.[1]) return quotedMatch[1].trim();
  const bareMatch = candidate.match(new RegExp(`['"]?${key}['"]?\\s*:\\s*([^,}\\n]+)`, "i"));
  return bareMatch?.[1]?.trim() ?? null;
}

export const extractTitleFromTextCandidate = (text: string) =>
  extractValueFromTextCandidate(text, "title");
