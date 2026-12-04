export const transferIpcChannels = {
  grantSources: "transfer:grant-sources",
  grantDroppedSources: "transfer:grant-dropped-sources",
  startDrag: "transfer:start-drag",
  beginFinderDrop: "transfer:begin-finder-drop",
  finishFinderDrop: "transfer:finish-finder-drop",
  registerPublishedFile: "transfer:register-published-file",
  grantRemoveHostFiles: "transfer:grant-remove-host-files",
  pickDestination: "transfer:pick-destination",
  grantDownloadsPath: "transfer:grant-downloads-path",
} as const;
