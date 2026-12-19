import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";

/** Content type for a served file, falling back to opaque bytes for unknown extensions. */
export const contentTypeForPath = (filePath: string): string =>
  Option.getOrElse(Mime.getType(filePath), () => "application/octet-stream");
