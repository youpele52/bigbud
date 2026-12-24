export function chatComposerPlaceholder(input: {
  shellMode: boolean;
  hasPendingRequest: boolean;
  planFeedback: boolean;
  disconnected: boolean;
}): string {
  if (input.shellMode) return "Enter shell command";
  if (input.hasPendingRequest) return "Write a chat message to queue";
  if (input.planFeedback)
    return "Add feedback to refine the plan, or leave this blank to implement it";
  if (input.disconnected) return "What are we working on?";
  return "Ask anything, @tag files/folders, or use / to show available commands";
}
