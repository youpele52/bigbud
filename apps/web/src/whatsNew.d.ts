declare module "virtual:bigbud-whats-new" {
  import type { WhatsNewNotes } from "@bigbud/shared/changelog";

  /** `null` only on the dev server, when the changelog could not be read. */
  const notes: WhatsNewNotes | null;
  export default notes;
}
