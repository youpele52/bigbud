import type { ModelSelection } from "@bigbud/contracts";

import type { InternalTextGenerationContext } from "./TextGeneration.ts";

/** Only the completed reply and fixed instructions are sent: no thread, tools or files. */
export interface SpokenSummaryGenerationInput extends InternalTextGenerationContext {
  /** An empty private folder, never a workspace. */
  readonly cwd: string;
  readonly text: string;
  readonly modelSelection: ModelSelection;
}

export interface SpokenSummaryGenerationResult {
  readonly summary: string;
}

export interface DictationCleanupCandidate {
  readonly id: number;
  /** UTF-8 byte offsets into `text`. */
  readonly start: number;
  readonly end: number;
}

/** Only the dictated text, its candidate spans and fixed instructions are sent. */
export interface DictationCleanupGenerationInput extends InternalTextGenerationContext {
  /** An empty private folder, never a workspace. */
  readonly cwd: string;
  readonly text: string;
  readonly candidates: ReadonlyArray<DictationCleanupCandidate>;
  readonly modelSelection: ModelSelection;
}

export interface DictationCleanupGenerationResult {
  /** Unchecked; the caller validates every ID against its candidates. */
  readonly dropIds: ReadonlyArray<number>;
}
