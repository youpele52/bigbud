/** Full replies by default; Summary sends the reply to a model, so it is opt-in. */
export const DEFAULT_READBACK_MODE = "full";
export const VOICE_PREVIEW_SENTENCE = "This is how bigbud will read your chat replies.";
export const SPEAKING_RATE = { min: 0.5, max: 2, step: 0.1 } as const;

// A request and even its opening delimiter can arrive across separate deltas or pages.
export function createReadbackFilter() {
  let hidden = false;
  let pending = "";
  return (input: string, final: boolean) => {
    let source = pending + input;
    pending = "";
    let result = "";
    for (;;) {
      const marker = hidden ? "</automation_request>" : "<automation_request>";
      const index = source.search(hidden ? /<\/automation_request>/i : /<automation_request>/i);
      if (index < 0) {
        const last = source.lastIndexOf("<");
        if (!final && last >= 0 && marker.startsWith(source.slice(last).toLowerCase())) {
          pending = source.slice(last);
          source = source.slice(0, last);
        }
        return result + (hidden ? "" : source);
      }
      if (!hidden) result += source.slice(0, index);
      source = source.slice(index + marker.length);
      hidden = !hidden;
    }
  };
}

export function visibleAssistantText(text: string, final = true): string {
  const end = text.charCodeAt(text.length - 1);
  return createReadbackFilter()(
    !final && end >= 0xd800 && end <= 0xdbff ? text.slice(0, -1) : text,
    final,
  );
}
