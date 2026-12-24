import { readFile } from "node:fs/promises";

import { extractWhatsNew, type WhatsNewNotes } from "@bigbud/shared/changelog";
import { normalizePath, type Plugin } from "vite";

const MODULE_ID = "virtual:bigbud-whats-new";
const RESOLVED_MODULE_ID = `\0${MODULE_ID}`;

/** Serve the release notes the app needs, extracted from the changelog, as a virtual module. */
export function whatsNewPlugin(changelogPath: string): Plugin {
  const watchedPath = normalizePath(changelogPath);
  let isBuild = false;

  const readNotes = async (): Promise<WhatsNewNotes> =>
    extractWhatsNew(await readFile(changelogPath, "utf8"));

  return {
    name: "bigbud-whats-new",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    configureServer(server) {
      // The changelog is outside the web app's root, so Vite does not watch it by itself.
      server.watcher.add(changelogPath);
    },
    resolveId(id) {
      return id === MODULE_ID ? RESOLVED_MODULE_ID : undefined;
    },
    async load(id) {
      if (id !== RESOLVED_MODULE_ID) return undefined;
      let notes: WhatsNewNotes | null = null;
      try {
        notes = await readNotes();
      } catch (error) {
        const message = `Could not read the What's new notes from ${changelogPath}. ${
          error instanceof Error ? error.message : String(error)
        }`;
        if (isBuild) this.error(message);
        // A half-edited changelog must not break the dev server.
        this.warn(message);
      }
      return { code: `export default ${JSON.stringify(notes)};`, map: null };
    },
    hotUpdate({ file, modules }) {
      if (file !== watchedPath) return undefined;
      const notesModule = this.environment.moduleGraph.getModuleById(RESOLVED_MODULE_ID);
      return notesModule ? [...modules, notesModule] : undefined;
    },
  };
}
