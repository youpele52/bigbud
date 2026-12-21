import { Effect, FileSystem, Path } from "effect";
import {
  isLocalExecutionTargetId,
  type ClientOrchestrationCommand,
  type OrchestrationCommand,
  type UploadChatAttachment,
  OrchestrationDispatchCommandError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@bigbud/contracts";

import { normalizeSshWorkspaceRoot } from "@bigbud/shared/remoteWorkspaceRoot";
import { resolveAttachmentPath } from "../attachments/attachmentStore";
import {
  createNormalizedAttachmentId,
  toNormalizedPathAttachment,
  withHydratedWorkspaceItem,
} from "./Normalizer.attachmentIdentity.ts";
import { persistSubmissionAttachment } from "./Normalizer.attachmentStorage.ts";
import { persistManagedAttachment } from "../attachments/managedAttachmentOwnership.ts";
import { ServerConfig } from "../startup/config";
import { parseBase64DataUrl } from "../attachments/imageMime";
import { resolveProviderSessionExecutionTargets } from "../provider/providerSessionExecutionTargets.ts";
import { WorkspacePaths } from "../workspace/Services/WorkspacePaths";
import { requireClientAttachmentsSupported } from "./Normalizer.attachments.ts";
import * as ProviderModeNormalizer from "./Normalizer.providerModes.ts";

export const normalizeDispatchCommand = (clientCommand: ClientOrchestrationCommand) =>
  Effect.gen(function* () {
    const modeCommand = yield* ProviderModeNormalizer.normalizeModeCommand(clientCommand);
    if (modeCommand) return modeCommand;
    if (clientCommand.type === "thread.provider-modes.set")
      return yield* ProviderModeNormalizer.normalizeProviderModesSetCommand(clientCommand);
    const command = yield* ProviderModeNormalizer.withValidatedCreateModeSelection(clientCommand);
    const canHydrateWorkspacePaths = yield* requireClientAttachmentsSupported(command);
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const serverConfig = yield* ServerConfig;
    const workspacePaths = yield* WorkspacePaths;

    const normalizeProjectWorkspaceRoot = (
      workspaceRoot: string,
      executionTargetId: string | null | undefined,
    ) => {
      const trimmedWorkspaceRoot = workspaceRoot.trim();
      // SSH: stored as the owner admits it (`/srv/app/` → `/srv/app`, `//` → `/`).
      if (executionTargetId?.startsWith("ssh:"))
        return Effect.succeed(normalizeSshWorkspaceRoot(trimmedWorkspaceRoot));
      if (!isLocalExecutionTargetId(executionTargetId)) {
        return Effect.succeed(trimmedWorkspaceRoot);
      }

      return workspacePaths.normalizeWorkspaceRoot(trimmedWorkspaceRoot).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationDispatchCommandError({
              message: cause.message,
            }),
        ),
      );
    };

    if (command.type === "project.create") {
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
      });
      return {
        ...command,
        workspaceRoot:
          command.workspaceRoot === null
            ? null
            : yield* normalizeProjectWorkspaceRoot(
                command.workspaceRoot,
                executionTargets.workspaceExecutionTargetId,
              ),
      } satisfies OrchestrationCommand;
    }

    if (command.type === "project.meta.update" && command.workspaceRoot !== undefined) {
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
      });
      return {
        ...command,
        workspaceRoot:
          command.workspaceRoot === null
            ? null
            : yield* normalizeProjectWorkspaceRoot(
                command.workspaceRoot,
                executionTargets.workspaceExecutionTargetId,
              ),
      } satisfies OrchestrationCommand;
    }

    if (command.type === "project.reconfigure") {
      return {
        ...command,
        workspaceRoot:
          command.workspaceRoot === null
            ? null
            : yield* normalizeProjectWorkspaceRoot(
                command.workspaceRoot,
                command.workspaceExecutionTargetId,
              ),
      } satisfies OrchestrationCommand;
    }

    if (
      command.type !== "thread.turn.start" &&
      command.type !== "thread.shell.run" &&
      command.type !== "thread.message.submit"
    ) {
      return command as OrchestrationCommand;
    }

    const writeAttachment = (attachmentId: string, destination: string, bytes: Uint8Array) =>
      persistManagedAttachment({
        attachmentsDir: serverConfig.attachmentsDir,
        attachmentId,
        creatorThreadId: command.threadId,
        destination,
        bytes,
        write: persistSubmissionAttachment(destination, bytes).pipe(
          Effect.map((created) => created === true),
        ),
      });

    const persistFileAttachment = (
      attachment: UploadChatAttachment,
      index: number,
      bytes: Uint8Array,
      sourcePath?: string,
    ) =>
      Effect.gen(function* () {
        const { name, mimeType } = attachment;
        if (
          bytes.byteLength === 0 ||
          bytes.byteLength >
            (mimeType.startsWith("image/")
              ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
              : PROVIDER_SEND_TURN_MAX_FILE_BYTES)
        ) {
          return yield* new OrchestrationDispatchCommandError({
            message: `File attachment '${name}' is empty or too large.`,
          });
        }

        const attachmentId = createNormalizedAttachmentId(command, index, attachment, bytes);
        if (!attachmentId) {
          return yield* new OrchestrationDispatchCommandError({
            message: "Failed to create a safe attachment id.",
          });
        }

        const persistedAttachment = {
          type: mimeType.startsWith("image/") ? ("image" as const) : ("file" as const),
          id: attachmentId,
          name,
          mimeType: mimeType.toLowerCase(),
          sizeBytes: bytes.byteLength,
          ...(sourcePath ? { sourcePath } : {}),
        };

        const attachmentPath = resolveAttachmentPath({
          attachmentsDir: serverConfig.attachmentsDir,
          attachment: persistedAttachment,
        });
        if (!attachmentPath) {
          return yield* new OrchestrationDispatchCommandError({
            message: `Failed to resolve persisted path for '${name}'.`,
          });
        }

        yield* fileSystem.makeDirectory(path.dirname(attachmentPath), { recursive: true }).pipe(
          Effect.mapError(
            () =>
              new OrchestrationDispatchCommandError({
                message: `Failed to create attachment directory for '${name}'.`,
              }),
          ),
        );
        yield* writeAttachment(attachmentId, attachmentPath, bytes).pipe(
          Effect.mapError(
            () =>
              new OrchestrationDispatchCommandError({
                message: `Failed to persist file attachment '${name}'.`,
              }),
          ),
        );

        return { persistedAttachment, attachmentPath };
      });

    const uploadedAttachments = command.message.attachments ?? [];
    const normalizedAttachments = yield* Effect.forEach(
      uploadedAttachments,
      (attachment, index) =>
        Effect.gen(function* () {
          // ── Image (base64 data-url) ──────────────────────────────────────────
          if (attachment.type === "image" && "dataUrl" in attachment) {
            const parsed = parseBase64DataUrl(attachment.dataUrl);
            if (!parsed || !parsed.mimeType.startsWith("image/")) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Invalid image attachment payload for '${attachment.name}'.`,
              });
            }

            const bytes = Buffer.from(parsed.base64, "base64");
            if (bytes.byteLength === 0 || bytes.byteLength > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Image attachment '${attachment.name}' is empty or too large.`,
              });
            }

            const attachmentId = createNormalizedAttachmentId(command, index, attachment, bytes);
            if (!attachmentId) {
              return yield* new OrchestrationDispatchCommandError({
                message: "Failed to create a safe attachment id.",
              });
            }

            const persistedAttachment = {
              type: "image" as const,
              id: attachmentId,
              name: attachment.name,
              mimeType: parsed.mimeType.toLowerCase(),
              sizeBytes: bytes.byteLength,
            };

            const attachmentPath = resolveAttachmentPath({
              attachmentsDir: serverConfig.attachmentsDir,
              attachment: persistedAttachment,
            });
            if (!attachmentPath) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Failed to resolve persisted path for '${attachment.name}'.`,
              });
            }

            yield* fileSystem.makeDirectory(path.dirname(attachmentPath), { recursive: true }).pipe(
              Effect.mapError(
                () =>
                  new OrchestrationDispatchCommandError({
                    message: `Failed to create attachment directory for '${attachment.name}'.`,
                  }),
              ),
            );
            yield* writeAttachment(attachmentId, attachmentPath, bytes).pipe(
              Effect.mapError(
                () =>
                  new OrchestrationDispatchCommandError({
                    message: `Failed to persist attachment '${attachment.name}'.`,
                  }),
              ),
            );

            return persistedAttachment;
          }

          // ── File (path transport) ────────────────────────────────────────────
          if (
            attachment.type === "file" &&
            "transport" in attachment &&
            attachment.transport === "path"
          ) {
            const sourceFilePath = attachment.filePath;

            // Basic path safety check — must be absolute, no traversal
            if (!path.isAbsolute(sourceFilePath)) {
              return yield* new OrchestrationDispatchCommandError({
                message: `File attachment '${attachment.name}' path must be absolute.`,
              });
            }

            const bytes = yield* fileSystem.readFile(sourceFilePath).pipe(
              Effect.mapError(
                () =>
                  new OrchestrationDispatchCommandError({
                    message: `Failed to read file attachment '${attachment.name}' at '${sourceFilePath}'.`,
                  }),
              ),
            );

            const { persistedAttachment } = yield* persistFileAttachment(
              attachment,
              index,
              bytes,
              sourceFilePath,
            );

            return persistedAttachment;
          }

          if (attachment.type === "path") {
            // Never hydrate another workspace's path from a matching local filename.
            if (
              !attachment.workspace &&
              canHydrateWorkspacePaths &&
              path.isAbsolute(attachment.path) &&
              attachment.entryKind === "file"
            ) {
              const stat = yield* fileSystem
                .stat(attachment.path)
                .pipe(Effect.orElseSucceed(() => null));
              if (stat?.type === "File") {
                const bytes = yield* fileSystem
                  .readFile(attachment.path)
                  .pipe(Effect.orElseSucceed(() => null));
                if (
                  bytes &&
                  bytes.byteLength > 0 &&
                  bytes.byteLength <= PROVIDER_SEND_TURN_MAX_FILE_BYTES
                ) {
                  const { persistedAttachment } = yield* persistFileAttachment(
                    attachment,
                    index,
                    bytes,
                    attachment.path,
                  );
                  return withHydratedWorkspaceItem(persistedAttachment, attachment);
                }
              }
            }

            const attachmentId = createNormalizedAttachmentId(command, index, attachment);
            if (!attachmentId) {
              return yield* new OrchestrationDispatchCommandError({
                message: "Failed to create a safe attachment id.",
              });
            }

            return toNormalizedPathAttachment(attachment, attachmentId);
          }

          if (attachment.type === "thread") {
            const attachmentId = createNormalizedAttachmentId(command, index, attachment);
            if (!attachmentId) {
              return yield* new OrchestrationDispatchCommandError({
                message: "Failed to create a safe attachment id.",
              });
            }

            return {
              type: "thread" as const,
              id: attachmentId,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              threadId: attachment.threadId,
              title: attachment.title,
              ...(command.type === "thread.message.submit" &&
              attachment.watchForCompletion !== undefined
                ? { watchForCompletion: attachment.watchForCompletion }
                : {}),
            };
          }

          // ── File (base64 transport) ──────────────────────────────────────────
          const parsed = parseBase64DataUrl(attachment.dataUrl);
          if (!parsed) {
            return yield* new OrchestrationDispatchCommandError({
              message: `Invalid base64 payload for file attachment '${attachment.name}'.`,
            });
          }

          const bytes = Buffer.from(parsed.base64, "base64");
          const { persistedAttachment, attachmentPath } = yield* persistFileAttachment(
            attachment,
            index,
            bytes,
          );

          // Web base64 transport: sourcePath = server-side copy (no original path available)
          return { ...persistedAttachment, sourcePath: attachmentPath };
        }),
      { concurrency: 1 },
    );

    if (command.type === "thread.message.submit") {
      const { attachments: _attachments, ...content } = command.message;
      const message: Extract<OrchestrationCommand, { type: "thread.message.submit" }>["message"] = {
        ...content,
        ...(command.message.attachments !== undefined
          ? { attachments: normalizedAttachments }
          : {}),
      };
      return { ...command, message } satisfies OrchestrationCommand;
    }
    return {
      ...command,
      message: {
        ...command.message,
        attachments: normalizedAttachments,
      },
    } satisfies OrchestrationCommand;
  });
