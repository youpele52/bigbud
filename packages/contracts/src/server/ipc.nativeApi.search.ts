import type {
  SearchConversationMessagesInput,
  SearchConversationMessagesResult,
} from "../orchestration/orchestration.search";

/** Searches saved messages; aborting `signal` cancels the query end to end. */
export type SearchConversationMessages = (
  input: SearchConversationMessagesInput,
  options?: { readonly signal?: AbortSignal },
) => Promise<SearchConversationMessagesResult>;
