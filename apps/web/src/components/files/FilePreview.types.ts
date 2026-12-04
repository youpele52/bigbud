import type { AnnotationIntent } from "../../stores/composer";

export interface CodeAnnotationDraft {
  intent: AnnotationIntent;
  comment: string;
  startLine: number;
  endLine: number;
  text: string;
}

export interface FilePreviewNavigationProps {
  readonly canNavigateBack: boolean;
  readonly canNavigateForward: boolean;
  readonly onNavigateBack: () => void;
  readonly onNavigateForward: () => void;
  readonly onClose?: (() => void) | undefined;
  readonly onPreviewLoadError?: ((error?: unknown) => void) | undefined;
}

export interface FilePreviewScrollProps {
  readonly initialScrollTop?: number | null | undefined;
  readonly onScrollPositionChange?: ((scrollTop: number) => void) | undefined;
  readonly onSearchMatch?: ((line: number) => void) | undefined;
}
