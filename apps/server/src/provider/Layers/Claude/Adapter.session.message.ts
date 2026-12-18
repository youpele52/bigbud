import type { ProviderSendTurnInput } from "@bigbud/contracts";
import type { ClaudeSdkUserContent } from "./Adapter.utils.message.ts";
import { Effect, type FileSystem } from "effect";

import { prepareManagedAttachmentContext } from "../../../attachments/providerAttachments.managed.ts";
import { normalizeClaudeImage } from "../../../attachments/providerImages.ts";
import { ProviderAdapterRequestError, ProviderAdapterValidationError } from "../../Errors.ts";
import {
  buildClaudeImageContentBlock,
  buildPromptText,
  buildUserMessage,
  isClaudeImageMimeType,
  toMessage,
} from "./Adapter.utils.ts";

export interface BuildUserMessageDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly serverConfig: { readonly attachmentsDir: string };
}

function preparationError(cause: unknown) {
  return new ProviderAdapterRequestError({
    provider: "claudeAgent",
    method: "turn/start",
    notSubmitted: true,
    // Filenames and file-system errors must not be interpreted as provider recovery signals.
    failureClass: "invalid-request",
    detail: toMessage(cause, "Failed to prepare attachments."),
    cause,
  });
}

export const makeBuildUserMessageEffect = (deps: BuildUserMessageDeps) => {
  const { serverConfig } = deps;
  return Effect.fn("buildUserMessageEffect")(function* (
    input: ProviderSendTurnInput,
    pathReachable = true,
  ) {
    const prepared = yield* Effect.tryPromise({
      try: () =>
        prepareManagedAttachmentContext(
          buildPromptText(input),
          input.attachments ?? [],
          serverConfig.attachmentsDir,
          pathReachable,
        ),
      catch: preparationError,
    });
    const sdkContent: Array<ClaudeSdkUserContent[number]> = [];

    for (const { attachment, bytes } of prepared.attachments) {
      if (attachment.type === "image") {
        const image = yield* Effect.tryPromise({
          try: () => normalizeClaudeImage(attachment, bytes),
          catch: preparationError,
        });
        if (!isClaudeImageMimeType(image.mimeType)) {
          return yield* new ProviderAdapterValidationError({
            provider: "claudeAgent",
            operation: "turn/start",
            notSubmitted: true,
            failureClass: "invalid-request",
            issue: `Unsupported Claude image attachment type '${attachment.mimeType}' for '${attachment.name}'. Convert a copy to PNG, JPEG, GIF, or WebP and reattach it, or remove the image before sending.`,
          });
        }

        sdkContent.push(
          buildClaudeImageContentBlock({
            mimeType: image.mimeType,
            bytes: image.bytes,
          }),
        );
        continue;
      }

      if (attachment.mimeType !== "application/pdf") continue;

      sdkContent.push({
        type: "document",
        source: {
          type: "base64",
          media_type: attachment.mimeType,
          data: bytes.toString("base64"),
        },
        title: attachment.name,
      });
    }

    const text = prepared.text;
    if (text.length > 0) {
      sdkContent.unshift({ type: "text", text });
    }

    return buildUserMessage({ sdkContent });
  });
};
