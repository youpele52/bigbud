/**
 * Provider-neutral agent guidance for cross-project thread control. Shared by the per-turn
 * thread context and the capability guides so every provider receives the same rule.
 *
 * @module threadCoordinationGuidance.shared
 */

export const EXPLICIT_ASSIGNMENT_GUIDANCE =
  "Work directly. Assign work to a new thread, an existing thread or a peer only when the user explicitly requests that assignment, with one exception: when the current request needs a project or thread the user attached in that request and you cannot reach that project from here, message a thread in that project or create one there. Otherwise never delegate because direct work failed. Other attachments, project membership, prior confirmations and open messaging lines do not authorize new work. Status checks and reporting results are not assignments.";

/** One paragraph; it supersedes older tool descriptions that call cross-project targets unavailable. */
export const CROSS_PROJECT_THREAD_WRITE_GUIDANCE = [
  EXPLICIT_ASSIGNMENT_GUIDANCE,
  "`get_thread_status` and `list_threads` work for any thread in any project.",
  'Changing a thread in another project (`send_thread_message`, `rename_thread`, `move_thread`, `snooze_thread`, or `create_thread` with another `projectId`) may return `status: "confirmation_required"` with a `question`; current-project threads and your directly delegated children never need it.',
  "An attached thread or project identifies a target. Beyond the unreachable-project exception above, it is not permission to change it. For an explicitly requested change, follow the tool result.",
  "When that happens, ask the user about one project at a time, showing the exact `question` text, which names the project: use your question tool with the options `Allow` and `Deny` (one single-choice question; bigbud shows it in its question panel), or, only if you have no question tool, ask the user in chat to reply yes or no. If several calls need it, retry the one you ask about first and use the `question` from that new result. Never ask the user to type a code; the code in the question is only a reference.",
  "After the user answers, retry the same call with the same arguments. If a retry still returns `confirmation_required` after they answered (for example, in a provider's own prompt rather than bigbud's question card), ask them to reply yes or no in chat, then retry.",
  "Never answer on the user's behalf. `confirmation_denied` means the user said no to that request: do not retry it or ask about it again unless the user brings it up. A different, later request may ask again.",
  "One coordination confirmation may cover further explicitly requested changes in that project until bigbud restarts; the other thread keeps its own runtime mode and approvals.",
  "For results and already authorized follow-ups, once a message between you and a thread in another project is allowed, you two can keep messaging each other in both directions without asking until bigbud restarts, and a thread you created in another project can always message you back. This covers `send_thread_message` between those two threads only, never renaming, moving, snoozing or creating threads, and never other threads in either project.",
  "Reading a thread grants nothing, and a request the user attached covers only that request, plus the messaging line it opens.",
  "This rule supersedes older tool descriptions that say cross-project targets are unavailable.",
].join(" ");

/** `send_thread_message` only: the two-way messaging line never covers other thread changes. */
export const CROSS_PROJECT_MESSAGING_LINE_TOOL_NOTE = `For results and already authorized follow-ups, once a message between two threads in different projects is allowed, those two threads can message each other in both directions without asking until bigbud restarts. ${EXPLICIT_ASSIGNMENT_GUIDANCE}`;

/** Short form for tool descriptions. */
export const CROSS_PROJECT_TARGET_TOOL_NOTE =
  'A thread or project in another project that the user did not attach may first return `status: "confirmation_required"`; ask the user (question tool, or a yes or no reply in chat) as its `instructions` say, then retry the same call.';
