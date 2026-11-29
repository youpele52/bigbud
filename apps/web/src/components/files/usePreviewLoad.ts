import { useCallback, useEffect, useRef, useState } from "react";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type {
  ProjectFileEditCapability,
  ProjectFileTextFormat,
} from "@bigbud/contracts/workspace/project";
import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";
import { readSshErrorDetails } from "../../lib/ssh.errorInfo";
import { readNativeApi } from "../../rpc/nativeApi";
import { getFileEditReadEpoch } from "./fileEditDrafts.state";
import { presentFilesErrorMessage } from "./FilesPanel.errors";
import { readPreviewTextParts } from "./usePreviewLoad.parts";

interface PreviewState {
  fileKey: string | null;
  loading: boolean;
  loaded: boolean;
  contents: string;
  truncated: boolean;
  sizeBytes: number | null;
  sha256: string | null;
  /** Server-reported editing support; null when unknown (older server or failed read). */
  edit: ProjectFileEditCapability | null;
  /** Detected encoding, BOM and line endings (E4b); null when unknown. */
  textFormat: ProjectFileTextFormat | null;
  error: string | null;
  refreshError: string | null;
  /** The server's structured SSH specifics for `error` or `refreshError`. */
  errorSshDetails: SshErrorDetails | null;
  readVersion: number;
  readEpoch: number;
  /** E4d: characters of a large text received so far, while it arrives in parts. */
  partsProgress?: { readonly done: number; readonly total: number } | undefined;
}

interface UsePreviewLoadInput {
  cwd: string;
  relativePath: string;
  executionTargetId?: string | undefined;
  /** E4d "Reopen with encoding…": the encoding the user chose, if any. */
  encoding?: ProjectFileReopenEncoding | undefined;
  /** E4d: `relativePath` names a non-UTF-8 entry by its listing escape. */
  nameEscaped?: boolean | undefined;
  onLoadError?: ((error: unknown) => void) | undefined;
}

interface InFlightPreview {
  readonly fileKey: string;
  readonly controller: AbortController;
  readonly promise: Promise<void>;
  /** The one refresh queued behind this read, shared by every refresh that joined it. */
  trailing: Promise<void> | null;
}

interface LoadOptions {
  readonly preserveContents?: boolean;
  /** Watch refreshes only: join a read of this file in flight (see `joinInFlight`). */
  readonly coalesce?: boolean;
}
type LoadPreview = (options?: LoadOptions) => Promise<void>;

/**
 * A watch refresh while this file is already being read joins that read, plus one more read
 * started after it (so a change during the read is not missed), instead of reading it twice
 * at once. Explicit refreshes never join: a draft's disk verification needs a read that
 * starts after its own event, so those supersede the read in flight instead.
 */
function joinInFlight(
  ref: { readonly current: InFlightPreview | null },
  latestLoad: { readonly current: LoadPreview | null },
  fileKey: string,
  options: LoadOptions | undefined,
): Promise<void> | null {
  const inFlight = ref.current;
  if (!options?.coalesce || !inFlight || inFlight.fileKey !== fileKey) return null;
  inFlight.trailing ??= inFlight.promise.then(() => {
    // Superseded or unmounted meanwhile: nothing left to refresh.
    if (inFlight.controller.signal.aborted) return;
    return latestLoad.current?.({ preserveContents: true });
  });
  return inFlight.trailing;
}

const INITIAL_STATE: PreviewState = {
  fileKey: null,
  loading: true,
  loaded: false,
  contents: "",
  truncated: false,
  sizeBytes: null,
  sha256: null,
  edit: null,
  textFormat: null,
  error: null,
  refreshError: null,
  errorSshDetails: null,
  readVersion: 0,
  readEpoch: 0,
};

export function usePreviewLoad({
  cwd,
  relativePath,
  executionTargetId,
  encoding,
  nameEscaped,
  onLoadError,
}: UsePreviewLoadInput) {
  const fileKey = JSON.stringify([executionTargetId ?? null, cwd, relativePath]);
  const [state, setState] = useState<PreviewState>(INITIAL_STATE);
  const previewRequestIdRef = useRef(0);
  const inFlightRef = useRef<InFlightPreview | null>(null);
  const latestLoadRef = useRef<LoadPreview | null>(null);

  const loadPreview = useCallback(
    (options?: LoadOptions): Promise<void> => {
      const joined = joinInFlight(inFlightRef, latestLoadRef, fileKey, options);
      if (joined) return joined;
      const requestId = ++previewRequestIdRef.current;
      // Anything else supersedes the read in flight: its server work is interrupted.
      inFlightRef.current?.controller.abort();
      const controller = new AbortController();
      const readEpoch = getFileEditReadEpoch(fileKey);
      const preserveContents = options?.preserveContents ?? false;

      setState((current) =>
        preserveContents
          ? {
              ...current,
              loading: true,
              refreshError: null,
              errorSshDetails: null,
            }
          : { ...INITIAL_STATE, fileKey },
      );

      const api = readNativeApi();
      if (!api) {
        setState((current) => {
          if (requestId !== previewRequestIdRef.current) {
            return current;
          }

          if (preserveContents && current.loaded) {
            return {
              ...current,
              loading: false,
              refreshError: "Native API not found.",
              errorSshDetails: null,
            };
          }

          return {
            fileKey,
            loading: false,
            loaded: false,
            contents: "",
            truncated: false,
            sizeBytes: null,
            sha256: null,
            edit: null,
            textFormat: null,
            error: "Native API not found.",
            refreshError: null,
            errorSshDetails: null,
            readVersion: 0,
            readEpoch,
          };
        });
        return Promise.resolve();
      }

      const read = api.projects
        .readFilePreview(
          {
            cwd,
            relativePath,
            ...(executionTargetId ? { executionTargetId } : {}),
            delivery: "parts",
            ...(encoding ? { encoding } : {}),
            ...(nameEscaped ? { nameEscaped: true } : {}),
          },
          { signal: controller.signal },
        )
        .then(async (result) => {
          // E4d: a large text comes in parts; the preview shows how much has arrived.
          const contents = result.textParts
            ? await readPreviewTextParts(api, result.textParts, controller.signal, (done, total) =>
                setState((current) =>
                  requestId === previewRequestIdRef.current
                    ? { ...current, partsProgress: { done, total } }
                    : current,
                ),
              )
            : result.contents;
          setState((current) => {
            if (requestId !== previewRequestIdRef.current) {
              return current;
            }

            return {
              fileKey,
              loading: false,
              loaded: true,
              contents,
              truncated: result.truncated,
              sizeBytes: result.sizeBytes ?? null,
              sha256: result.sha256 ?? null,
              edit: result.edit ?? null,
              textFormat: result.textFormat ?? null,
              error: null,
              refreshError: null,
              errorSshDetails: null,
              readVersion: requestId,
              readEpoch,
            };
          });
        })
        .catch((error) => {
          if (requestId !== previewRequestIdRef.current) return;
          onLoadError?.(error);
          const message = presentFilesErrorMessage(
            error instanceof Error ? error.message : "Failed to load preview.",
            executionTargetId,
          );
          const errorSshDetails = readSshErrorDetails(error);

          setState((current) => {
            if (requestId !== previewRequestIdRef.current) {
              return current;
            }

            if (preserveContents && current.loaded) {
              return {
                ...current,
                loading: false,
                refreshError: message,
                errorSshDetails,
              };
            }

            return {
              fileKey,
              loading: false,
              loaded: false,
              contents: "",
              truncated: false,
              sizeBytes: null,
              sha256: null,
              edit: null,
              textFormat: null,
              error: message,
              refreshError: null,
              errorSshDetails,
              readVersion: 0,
              readEpoch,
            };
          });
        })
        .finally(() => {
          if (inFlightRef.current?.controller === controller) inFlightRef.current = null;
        });
      inFlightRef.current = { fileKey, controller, promise: read, trailing: null };
      return read;
    },
    [cwd, encoding, executionTargetId, fileKey, nameEscaped, onLoadError, relativePath],
  );
  useEffect(() => {
    latestLoadRef.current = loadPreview;
  }, [loadPreview]);

  useEffect(
    () => () => {
      ++previewRequestIdRef.current;
      inFlightRef.current?.controller.abort();
      inFlightRef.current = null;
    },
    [loadPreview],
  );

  const refreshPreview = useCallback(() => {
    return loadPreview({ preserveContents: true });
  }, [loadPreview]);
  /** For change notifications: coalesces with a read of this file already in flight. */
  const refreshPreviewOnChange = useCallback(() => {
    return loadPreview({ preserveContents: true, coalesce: true });
  }, [loadPreview]);

  return {
    state: state.fileKey === fileKey ? state : INITIAL_STATE,
    loadPreview,
    refreshPreview,
    refreshPreviewOnChange,
  };
}
