import type { WS_METHODS } from "@bigbud/contracts";
import type {
  ProjectDirectoryWatchEvent,
  ProjectDirectoryWatchInput,
} from "@bigbud/contracts/workspace/project";

import type { RpcUnaryMethod, StreamSubscriptionOptions } from "./wsRpcClient.types";

/** Files and project RPCs (`projects.*`), including E4c patch-save progress. */
export interface ProjectsRpcClient {
  readonly listDirectory: RpcUnaryMethod<typeof WS_METHODS.projectsListDirectory>;
  readonly onDirectoryChange: (
    input: ProjectDirectoryWatchInput,
    listener: (event: ProjectDirectoryWatchEvent) => void,
    options?: StreamSubscriptionOptions,
  ) => () => void;
  readonly readFilePreview: RpcUnaryMethod<
    typeof WS_METHODS.projectsReadFilePreview,
    [options?: { readonly signal?: AbortSignal }]
  >;
  readonly searchFileContents: RpcUnaryMethod<typeof WS_METHODS.projectsSearchFileContents>;
  readonly searchEntries: RpcUnaryMethod<typeof WS_METHODS.projectsSearchEntries>;
  readonly writeFile: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFile>;
  readonly writeFileProgress: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFileProgress>;
  readonly writeFileUpload: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFileUpload>;
  readonly readFilePreviewPart: RpcUnaryMethod<
    typeof WS_METHODS.projectsReadFilePreviewPart,
    [options?: { readonly signal?: AbortSignal }]
  >;
  readonly authorizeFilePreview: RpcUnaryMethod<typeof WS_METHODS.projectsAuthorizeFilePreview>;
  readonly statFile: RpcUnaryMethod<typeof WS_METHODS.projectsStatFile>;
  readonly entryActions: RpcUnaryMethod<typeof WS_METHODS.projectsEntryActions>;
  readonly createDirectory: RpcUnaryMethod<typeof WS_METHODS.projectsCreateDirectory>;
  readonly deleteEntry: RpcUnaryMethod<typeof WS_METHODS.projectsDeleteEntry>;
}
