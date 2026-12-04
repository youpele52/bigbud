/**
 * The neutral phrase server error text uses in place of an SSH host's name. Server messages (and
 * so traces and logs) never carry a host, user or alias; the web, which knows the error's target,
 * replaces this phrase with the host's display name when it renders the message.
 */
export const SSH_HOST_PHRASE = "this SSH host";

/** Matches the phrase mid-sentence and at a sentence start. */
export const SSH_HOST_PHRASE_PATTERN = /\b[Tt]his SSH host\b/gu;
