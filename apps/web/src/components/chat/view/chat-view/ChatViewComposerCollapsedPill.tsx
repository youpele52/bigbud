import { type ProviderKind } from "@bigbud/contracts";
import { cn } from "~/lib/utils";

import {
  PROVIDER_ICON_BY_PROVIDER,
  providerIconClassName,
} from "../../provider/ProviderModelPicker.models";

/** Tab from the empty editor to reveal controls without having to type a draft. */
export function ChatViewComposerExpandTarget({ onExpand }: { onExpand: () => void }) {
  return (
    <button
      type="button"
      aria-label="Expand composer"
      data-chat-composer-expand="true"
      className="absolute inset-0 cursor-text rounded-full outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      onClick={onExpand}
    />
  );
}

export function ChatViewComposerCollapsedPill({
  provider,
  iconClassName,
  placeholder,
  onExpandDraft,
}: {
  provider: ProviderKind;
  iconClassName?: string | undefined;
  placeholder: string;
  onExpandDraft?: (() => void) | undefined;
}) {
  const ProviderIcon = PROVIDER_ICON_BY_PROVIDER[provider];
  const icon = (
    <ProviderIcon
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0",
        providerIconClassName(provider, "text-muted-foreground/70"),
        iconClassName,
      )}
    />
  );
  return (
    <span
      data-chat-composer-collapsed-provider="true"
      className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5 px-2 sm:pl-3"
    >
      {onExpandDraft ? (
        <button
          type="button"
          aria-label="Expand composer for provider and model controls"
          className="pointer-events-auto -m-2 shrink-0 cursor-pointer rounded-full p-2 focus-visible:ring-2 focus-visible:ring-ring"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onExpandDraft}
        >
          {icon}
        </button>
      ) : (
        icon
      )}
      <span aria-hidden="true" className="truncate text-sm text-muted-foreground/35">
        {placeholder}
      </span>
    </span>
  );
}
