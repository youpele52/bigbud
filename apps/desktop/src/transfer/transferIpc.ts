import { app, BrowserWindow, dialog, nativeImage } from "electron";
import * as fsSync from "node:fs";
import { getTransferGrantKeyHex } from "./transferGrantKey";
import { authorizedHandle, authorizedOn } from "../window/ipcAuthorization";
import { showDesktopConfirmDialog } from "../window/confirmDialog";
import {
  canonicalizeTransferDirectory,
  canonicalizeTransferSource,
  mintTransferGrant,
} from "./transferGrants";

import { transferIpcChannels } from "./transferChannels";
import { registerFinderPromiseIpc } from "./finderPromiseIpc";
import {
  consumePublishedFile,
  registerDestinationFolder,
  registerPublishedFile,
  resolveDestinationFolder,
} from "./transferDragRegistry";
import {
  isPublishedPathWithinRoot,
  verifyAndConsumePublishedGrant,
} from "./transferPublishedAssertion";
import { confirmAndMintRemoveHostFilesGrant } from "./transferRemoveHostFiles";
export { transferIpcChannels } from "./transferChannels";
const MAIN_ROLE = ["main"] as const;

function validTarget(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.includes("\u0000") &&
    !value.includes("\r") &&
    !value.includes("\n")
  );
}
function mint(input: Parameters<typeof mintTransferGrant>[1]) {
  const key = getTransferGrantKeyHex();
  return key ? mintTransferGrant(key, input) : null;
}

/** Transfer grants are deliberately local-main-only; no renderer-provided root is trusted. */
export function registerTransferIpc(): void {
  registerFinderPromiseIpc();
  authorizedHandle(
    transferIpcChannels.grantSources,
    MAIN_ROLE,
    async (event, rawTarget: unknown) => {
      if (!validTarget(rawTarget)) return null;
      const owner = BrowserWindow.fromWebContents(event.sender);
      const options = {
        properties: ["openFile", "openDirectory", "multiSelections"],
      } satisfies Electron.OpenDialogOptions;
      const selected = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (selected.canceled || selected.filePaths.length === 0 || selected.filePaths.length > 256)
        return null;
      const paths: string[] = [];
      for (const rawPath of selected.filePaths) {
        const canonical = await canonicalizeTransferSource(rawPath);
        if (!canonical) return null;
        paths.push(canonical);
      }
      const grants = paths.map((canonicalLocalPath) =>
        mint({
          operation: "upload",
          direction: "upload",
          canonicalLocalPath,
          targetId: rawTarget,
        }),
      );
      return grants.every(Boolean) ? grants : null;
    },
  );

  authorizedHandle(
    transferIpcChannels.grantDroppedSources,
    MAIN_ROLE,
    async (_event, rawPaths: unknown, rawTarget: unknown) => {
      if (
        !validTarget(rawTarget) ||
        !Array.isArray(rawPaths) ||
        rawPaths.length === 0 ||
        rawPaths.length > 256
      )
        return null;
      const canonicalPaths: string[] = [];
      for (const rawPath of rawPaths) {
        const canonical = await canonicalizeTransferSource(rawPath);
        if (!canonical || canonicalPaths.includes(canonical)) return null;
        canonicalPaths.push(canonical);
      }
      const grants = canonicalPaths.map((canonicalLocalPath) =>
        mint({ operation: "upload", direction: "upload", canonicalLocalPath, targetId: rawTarget }),
      );
      return grants.every(Boolean) ? grants : null;
    },
  );

  authorizedHandle(
    transferIpcChannels.pickDestination,
    MAIN_ROLE,
    async (event, rawTarget: unknown) => {
      if (!validTarget(rawTarget)) return null;
      const owner = BrowserWindow.fromWebContents(event.sender);
      const options = {
        defaultPath: app.getPath("downloads"),
        properties: ["openDirectory", "createDirectory"],
      } satisfies Electron.OpenDialogOptions;
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) return null;
      const canonicalLocalPath = await canonicalizeTransferDirectory(result.filePaths[0]);
      if (!canonicalLocalPath) return null;
      const grant = mint({
        operation: "download",
        direction: "download",
        canonicalLocalPath,
        targetId: rawTarget,
      });
      if (!grant) return null;
      const grantId = registerDestinationFolder(canonicalLocalPath);
      return { path: canonicalLocalPath, grant, grantId };
    },
  );

  authorizedHandle(
    transferIpcChannels.registerPublishedFile,
    MAIN_ROLE,
    (_event, rawDestinationGrantId: unknown, rawAssertion: unknown) => {
      const destination = resolveDestinationFolder(rawDestinationGrantId);
      if (!destination) return null;
      const assertion = verifyAndConsumePublishedGrant(
        rawAssertion,
        getTransferGrantKeyHex(),
        destination.root,
      );
      if (!assertion || !isPublishedPathWithinRoot(assertion.canonicalLocalPath, destination.root))
        return null;
      try {
        const publishedPath = assertion.canonicalLocalPath;
        const rootStat = fsSync.lstatSync(destination.root);
        const stat = fsSync.lstatSync(publishedPath);
        const realRoot = fsSync.realpathSync(destination.root);
        const realPath = fsSync.realpathSync(publishedPath);
        if (
          !rootStat.isDirectory() ||
          rootStat.isSymbolicLink() ||
          realRoot !== destination.root ||
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          realPath !== publishedPath ||
          !isPublishedPathWithinRoot(realPath, realRoot) ||
          stat.birthtimeMs <= destination.issuedAt
        )
          return null;
        return registerPublishedFile(publishedPath, destination.root, destination.issuedAt);
      } catch {
        return null;
      }
    },
  );

  authorizedOn(transferIpcChannels.startDrag, MAIN_ROLE, (event, rawDragId: unknown) => {
    const published = consumePublishedFile(rawDragId);
    if (!published) {
      event.returnValue = false;
      return;
    }
    try {
      const rootStat = fsSync.lstatSync(published.root);
      const stat = fsSync.lstatSync(published.path);
      const realRoot = fsSync.realpathSync(published.root);
      const realPath = fsSync.realpathSync(published.path);
      if (
        !rootStat.isDirectory() ||
        rootStat.isSymbolicLink() ||
        realRoot !== published.root ||
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        realPath !== published.path ||
        !isPublishedPathWithinRoot(realPath, realRoot) ||
        stat.birthtimeMs <= published.destinationIssuedAt
      ) {
        event.returnValue = false;
        return;
      }
      event.sender.startDrag({ file: published.path, icon: nativeImage.createEmpty() });
      event.returnValue = true;
    } catch {
      event.returnValue = false;
    }
  });

  authorizedHandle(
    transferIpcChannels.grantDownloadsPath,
    MAIN_ROLE,
    async (_event, rawTarget: unknown) => {
      if (!validTarget(rawTarget)) return null;
      const canonicalLocalPath = await canonicalizeTransferDirectory(app.getPath("downloads"));
      if (!canonicalLocalPath) return null;
      const grant = mint({
        operation: "download",
        direction: "download",
        canonicalLocalPath,
        targetId: rawTarget,
      });
      if (!grant) return null;
      const grantId = registerDestinationFolder(canonicalLocalPath);
      return { path: canonicalLocalPath, grant, grantId };
    },
  );

  authorizedHandle(
    transferIpcChannels.grantRemoveHostFiles,
    MAIN_ROLE,
    (event, rawTargetId: unknown) =>
      confirmAndMintRemoveHostFilesGrant(rawTargetId, getTransferGrantKeyHex(), (message) =>
        showDesktopConfirmDialog(message, BrowserWindow.fromWebContents(event.sender)),
      ),
  );
}
