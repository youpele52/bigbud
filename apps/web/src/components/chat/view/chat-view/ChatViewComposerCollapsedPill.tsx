import { type ProviderKind } from "@bigbud/contracts";
import { cn } from "~/lib/utils";

import {
  PROVIDER_ICON_BY_PROVIDER,
  providerIconClassName,
} from "../../provider/ProviderModelPicker.models";

/** Mouse-only hit target over the whole pill; the editor stays the keyboard and AT entry point. */
export function ChatViewComposerExpandTarget({ onExpand }: { onExpand: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      aria-label="Expand composer"
      data-chat-composer-expand="true"
      className="absolute inset-0 cursor-text rounded-full outline-none"
      onClick={onExpand}
    />
  );
}

export function ChatViewComposerCollapsedPill({
  provider,
  iconClassName,
  placeholder,
}: {
  provider: ProviderKind;
  iconClassName?: string | undefined;
  placeholder: string;
}) {
  const ProviderIcon = PROVIDER_ICON_BY_PROVIDER[provider];
  return (
    <span
      data-chat-composer-collapsed-provider="true"
      className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5 px-2 sm:pl-3"
    >
      <ProviderIcon
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0",
          providerIconClassName(provider, "text-muted-foreground/70"),
          iconClassName,
        )}
      />
      <span aria-hidden="true" className="truncate text-sm text-muted-foreground/35">
        {placeholder}
      </span>
    </span>
  );
}
