/**
 * Antigravity provider-card copy. Plan decision D3(a): sign-in is the user's own
 * `agy login`, shared with bigbud's private profile through the system keyring.
 */
export const ANTIGRAVITY_SIGN_IN_INSTRUCTION =
  "Sign in by running `agy login` in a terminal, then check again. bigbud never sees or stores your Google sign-in.";

export const ANTIGRAVITY_SETUP_URL = "https://antigravity.google/docs/install/";

export const ANTIGRAVITY_BINARY_DESCRIPTION = `Path to your Antigravity CLI (agy). bigbud runs it in a private bigbud profile, stored in bigbud's state folder under providers/antigravity/default, so your own agy conversations, settings and rules are not used or changed. To reset it, quit bigbud and delete that profile folder. ${ANTIGRAVITY_SIGN_IN_INSTRUCTION}`;
