import { join } from "node:path";
import type { VoiceModel } from "@bigbud/contracts/voice";
import { validId } from "./preferences";

const roles = ["encoder", "decoder", "joiner", "tokens"] as const;
type Role = (typeof roles)[number];
interface Component {
  role: Role;
  filename: string;
  bytes: number;
  sha256: string;
}
export interface PackageModel extends VoiceModel {
  sha256: string;
  minFreeRam: number;
  revision: string;
  directory: string;
  previewMode: "streaming" | "windowed";
  files: Component[];
}

export function publicModel(row: VoiceModel | PackageModel, ranked: readonly string[]): VoiceModel {
  const { id, name, bytes, languages, live, installed, external, license, repository, sha256 } =
    row;
  return {
    id,
    name,
    bytes,
    languages,
    live,
    installed,
    external,
    license,
    ...(sha256 ? { sha256 } : {}),
    repository: `https://huggingface.co/${repository}`,
    compatible: id === "speech-detector" || ranked.includes(id),
    ...("files" in row
      ? {
          runtimeRequired: true,
          previewMode: row.previewMode,
          regional: row.regional === true,
          minFreeRam: row.minFreeRam,
        }
      : {}),
  };
}

const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function isComponent(file: Component) {
  return (
    file &&
    roles.includes(file.role) &&
    file.filename === (file.role === "tokens" ? "tokens.txt" : `${file.role}.onnx`) &&
    Number.isSafeInteger(file.bytes) &&
    file.bytes > 0 &&
    file.bytes < 4_000_000_000 &&
    digest(file.sha256)
  );
}

export function isPackageModel(
  value: unknown,
  authorized: readonly string[],
): value is PackageModel {
  if (!value || typeof value !== "object") return false;
  const p = value as PackageModel;
  return (
    validId(p.id) &&
    p.id !== "speech-detector" &&
    p.id !== "apple-speech" &&
    p.id !== "voice-runtime" &&
    Number.isSafeInteger(p.minFreeRam) &&
    p.minFreeRam > 0 &&
    digest(p.sha256) &&
    authorized.includes(p.sha256) &&
    typeof p.revision === "string" &&
    /^[a-f0-9]{40}$/.test(p.revision) &&
    typeof p.repository === "string" &&
    /^[\w-]+\/[\w-][\w.-]*$/.test(p.repository) &&
    typeof p.directory === "string" &&
    /^[\w-][\w.-]{0,127}$/.test(p.directory) &&
    typeof p.name === "string" &&
    !!p.name &&
    typeof p.license === "string" &&
    !!p.license &&
    Array.isArray(p.languages) &&
    p.languages.length > 0 &&
    p.languages.every((tag) => typeof tag === "string" && /^[a-zA-Z-]{2,16}$/.test(tag)) &&
    (p.previewMode === "streaming" || p.previewMode === "windowed") &&
    p.live === (p.previewMode === "streaming") &&
    typeof p.regional === "boolean" &&
    typeof p.installed === "boolean" &&
    typeof p.external === "boolean" &&
    (!p.external || p.installed) &&
    Array.isArray(p.files) &&
    p.files.length === roles.length &&
    p.files.every(isComponent) &&
    new Set(p.files.map((f) => f.role)).size === roles.length &&
    p.bytes === p.files.reduce((sum, f) => sum + f.bytes, 0)
  );
}

export function packagePartial(root: string, model: VoiceModel, role: Role) {
  if (!validId(model.id) || !digest(model.sha256) || !roles.includes(role))
    throw new Error("Invalid package component");
  return join(root, `${model.id}.${model.sha256}.${role}.partial`);
}
export function packagePartials(root: string, model: VoiceModel) {
  return roles.map((role) => packagePartial(root, model, role));
}
