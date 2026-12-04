import { WS_METHODS } from "@bigbud/contracts";

import { withOperationId } from "./wsRpcClient.operationId";
import type { WsTransport } from "./wsTransport";
import type { WsRpcClient } from "./wsRpcClient.types";

/** `projects.*`: listing, watching, previews, saves (and E4c save progress) and entry actions. */
export function createProjectsRpcClient(transport: WsTransport): WsRpcClient["projects"] {
  return {
    listDirectory: (input) =>
      transport.request((client) => client[WS_METHODS.projectsListDirectory](input)),
    onDirectoryChange: (input, listener, options) =>
      transport.subscribe(
        (client) => client[WS_METHODS.subscribeProjectDirectoryChanges](input),
        listener,
        options,
      ),
    readFilePreview: (input, options) =>
      transport.request((client) => client[WS_METHODS.projectsReadFilePreview](input), options),
    searchFileContents: (input) =>
      transport.request((client) => client[WS_METHODS.projectsSearchFileContents](input)),
    searchEntries: (input) =>
      transport.request((client) => client[WS_METHODS.projectsSearchEntries](input)),
    writeFile: (input) =>
      transport.request((client) =>
        client[WS_METHODS.projectsWriteFile](withOperationId(input, "workspace-write")),
      ),
    writeFileProgress: (input) =>
      transport.request((client) => client[WS_METHODS.projectsWriteFileProgress](input)),
    writeFileUpload: (input) =>
      transport.request((client) => client[WS_METHODS.projectsWriteFileUpload](input)),
    readFilePreviewPart: (input, options) =>
      transport.request((client) => client[WS_METHODS.projectsReadFilePreviewPart](input), options),
    authorizeFilePreview: (input) =>
      transport.request((client) => client[WS_METHODS.projectsAuthorizeFilePreview](input)),
    statFile: (input) => transport.request((client) => client[WS_METHODS.projectsStatFile](input)),
    entryActions: (input) =>
      transport.request((client) => client[WS_METHODS.projectsEntryActions](input)),
    createDirectory: (input) =>
      transport.request((client) =>
        client[WS_METHODS.projectsCreateDirectory](withOperationId(input, "workspace-mkdir")),
      ),
    deleteEntry: (input) =>
      transport.request((client) =>
        client[WS_METHODS.projectsDeleteEntry](withOperationId(input, "workspace-delete")),
      ),
  };
}
