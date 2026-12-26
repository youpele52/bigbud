import { Undo2Icon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsSearchProvider, useSettingsSearch } from "./SettingsSearch.context";
import { matchesSettingsSearchTerms, normalizeSettingsSearchQuery } from "./SettingsSearch.logic";
import { useSettingsScrollMemory } from "./settingsLastLocation.scroll";

export function SettingsSection({
  id,
  title,
  icon,
  headerAction,
  children,
}: {
  /** Deep-link target id (`/settings/<page>#<id>`, see `settingsAnchor.tsx`). */
  id?: string;
  title: string;
  icon?: ReactNode;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  const { query, terms } = useSettingsSearch();
  const sectionTerms = [...terms, title];
  const sectionMatches = matchesSettingsSearchTerms(query, sectionTerms);

  return (
    <section
      id={id}
      className="space-y-3 rounded-2xl transition-shadow duration-500 data-settings-highlighted:ring-2 data-settings-highlighted:ring-ring/40 data-settings-highlighted:ring-offset-4 data-settings-highlighted:ring-offset-background"
      data-settings-search-section=""
    >
      {sectionMatches ? <span hidden data-settings-search-match="" /> : null}
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {icon}
          {title}
        </h2>
        {headerAction}
      </div>
      <div className="relative overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-xs/5 not-dark:bg-clip-padding before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-2xl)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]">
        <SettingsSearchProvider query={query} terms={sectionTerms}>
          {children}
        </SettingsSearchProvider>
      </div>
    </section>
  );
}

export function SettingsRow({
  id,
  dataTestId,
  embedded = false,
  title,
  description,
  status,
  resetAction,
  control,
  children,
  searchTerms = [],
  macOnly = false,
  forceVisible = false,
  layout = "default",
  statusPlacement = "inline",
}: {
  /** Deep-link target id (`/settings/ai#<id>`, see `settingsAnchor.tsx`). */
  id?: string;
  dataTestId?: string;
  /** Part of a larger block (a host card): no divider above it and tighter spacing. */
  embedded?: boolean;
  /** Omitted for action rows whose button names the action (`SettingsActionRow`). */
  title?: ReactNode;
  description: string;
  status?: ReactNode;
  resetAction?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  searchTerms?: ReadonlyArray<string>;
  /** Marks a row that exists only in the macOS app; the caller still decides when to render it. */
  macOnly?: boolean;
  /** Explicit navigation targets remain reachable while an unrelated search is active. */
  forceVisible?: boolean;
  layout?: "default" | "three-quarter-control";
  statusPlacement?: "inline" | "below";
}) {
  const { query, terms } = useSettingsSearch();
  const titleTerms = typeof title === "string" ? [title] : [];
  const matches =
    forceVisible ||
    matchesSettingsSearchTerms(query, [
      ...terms,
      ...titleTerms,
      description,
      ...searchTerms,
      ...(macOnly ? ["macOS"] : []),
    ]);
  const isSearching = Boolean(normalizeSettingsSearchQuery(query));

  return (
    <div
      id={id}
      data-testid={dataTestId}
      className={cn(
        embedded
          ? "px-4 py-2 sm:px-5"
          : "border-t border-border px-4 py-4 first:border-t-0 sm:px-5",
        "transition-colors duration-500 data-settings-highlighted:bg-accent/60",
      )}
      data-settings-search-match={matches ? "" : undefined}
      hidden={isSearching && !matches}
    >
      <div
        className={
          layout === "three-quarter-control"
            ? "grid gap-3 sm:grid-cols-4 sm:gap-x-8 sm:items-center"
            : "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
        }
      >
        <div
          className={
            layout === "three-quarter-control"
              ? "min-w-0 space-y-1 sm:col-span-3"
              : "min-w-0 flex-1 space-y-1"
          }
        >
          {title !== undefined ? (
            <div className="flex min-h-5 items-center gap-1.5">
              <h3 className="text-sm font-medium text-foreground">{title}</h3>
              {macOnly ? (
                <Badge variant="outline" size="sm">
                  macOS
                </Badge>
              ) : null}
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                {resetAction}
              </span>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{description}</p>
          {status && statusPlacement === "inline" ? (
            <div className="pt-1 text-[11px] text-muted-foreground">{status}</div>
          ) : null}
        </div>
        {control ? (
          <div
            className={
              layout === "three-quarter-control"
                ? "flex w-full shrink-0 items-center gap-2 sm:col-span-1"
                : "flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end"
            }
          >
            {control}
          </div>
        ) : null}
      </div>
      {status && statusPlacement === "below" ? <div className="pt-3">{status}</div> : null}
      {children}
    </div>
  );
}

export function SettingResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Reset ${label} to default`}
            className="size-5 rounded-sm p-0 text-muted-foreground hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onClick();
            }}
          >
            <Undo2Icon className="size-3" />
          </Button>
        }
      />
      <TooltipPopup side="top">Reset to default</TooltipPopup>
    </Tooltip>
  );
}

export function SettingsPageContainer({ children }: { children: ReactNode }) {
  const { query } = useSettingsSearch();
  const isSearching = Boolean(normalizeSettingsSearchQuery(query));
  const scrollRef = useRef<HTMLDivElement>(null);
  useSettingsScrollMemory(scrollRef);

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-y-auto p-6"
      data-settings-searching={isSearching ? "" : undefined}
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {children}
        {isSearching ? (
          <p className="settings-search-empty text-sm text-muted-foreground" role="status">
            No settings found.
          </p>
        ) : null}
      </div>
    </div>
  );
}
