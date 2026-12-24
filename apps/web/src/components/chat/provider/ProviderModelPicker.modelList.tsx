import { type ProviderKind } from "@bigbud/contracts";
import { useContext, useMemo, useState, type ComponentProps } from "react";
import { CompactDropdownContext, revealDropdownSelection } from "../../ui/compactDropdown";
import { useIncrementalList } from "~/hooks/useIncrementalList";
import { SearchableMenuList } from "../../ui/SearchableMenuList";
import { MenuGroup, MenuGroupLabel, MenuRadioGroup, MenuRadioItem } from "../../ui/menu";
import { Spinner } from "../../ui/spinner";
import { Button } from "../../ui/button";
import { OpenCodeSetupMenuItem } from "./ProviderModelPicker.setup";
import { CopilotSetupMenuItem } from "./ProviderModelPicker.copilotSetup";
import { ContributorTrainingBadge } from "./ProviderModelPicker.contributorTrainingBadge";
import { cn } from "~/lib/utils";
import {
  groupModelOptions,
  modelOptionValue,
  type ModelOption,
  visibleModelOptionsForPicker,
} from "./ProviderModelPicker.models";

const INITIAL_VISIBLE_MODEL_COUNT = 5;
const VISIBLE_MODEL_COUNT_INCREMENT = 20;

export function ModelList({
  provider,
  selectedValue,
  options,
  recentOptions,
  loading = false,
  unavailableMessage,
  allowOpenCodeSetup = false,
  onSelect,
  onBack,
  searchbarClassName,
  groupLabelClassName,
  itemClassName,
  itemLabelClassName,
}: {
  provider: ProviderKind;
  selectedValue: string;
  options: ReadonlyArray<ModelOption>;
  recentOptions?: ReadonlyArray<ModelOption> | undefined;
  loading?: boolean;
  unavailableMessage?: string | undefined;
  allowOpenCodeSetup?: boolean;
  activationAction?: { readonly busy: boolean; readonly onClick: () => void } | undefined;
  onSelect: (value: string) => void;
  onBack?: () => void;
  searchbarClassName?: string | undefined;
  groupLabelClassName?: string | undefined;
  itemClassName?: string | undefined;
  itemLabelClassName?: string | undefined;
}) {
  const [query, setQuery] = useState("");
  const compact = useContext(CompactDropdownContext);
  const hasSearchQuery = query.trim().length > 0;
  const setupLabel =
    provider === "opencodeV2" ? "Native availability unverified" : "Provider not connected";

  const visibleOptions = useMemo(
    () => visibleModelOptionsForPicker(provider, options, recentOptions, query),
    [options, provider, query, recentOptions],
  );
  const filtered = useMemo(() => {
    if (!hasSearchQuery) return visibleOptions;
    const normalizedQuery = query.trim().toLowerCase();
    return visibleOptions.filter(
      (option) =>
        option.name.toLowerCase().includes(normalizedQuery) ||
        option.slug.toLowerCase().includes(normalizedQuery) ||
        option.group?.toLowerCase().includes(normalizedQuery),
    );
  }, [hasSearchQuery, query, visibleOptions]);
  const revealSelection = compact && !hasSearchQuery && selectedValue !== "";
  // Keep the first page bounded even when the saved choice is deep in the catalog.
  const pageOptions = useMemo(() => {
    if (
      !revealSelection ||
      recentOptions?.some((option) => modelOptionValue(option) === selectedValue)
    )
      return filtered;
    const index = filtered.findIndex((option) => modelOptionValue(option) === selectedValue);
    if (index < INITIAL_VISIBLE_MODEL_COUNT) return filtered;
    return [filtered[index]!, ...filtered.slice(0, index), ...filtered.slice(index + 1)];
  }, [filtered, recentOptions, revealSelection, selectedValue]);
  const modelList = useIncrementalList({
    items: pageOptions,
    resetKey: JSON.stringify([provider, query]),
    initialCount: INITIAL_VISIBLE_MODEL_COUNT,
    increment: VISIBLE_MODEL_COUNT_INCREMENT,
  });
  const renderedOptions = modelList.items;

  const showRecentOptions = Boolean(recentOptions && recentOptions.length > 0 && !hasSearchQuery);
  const grouped = useMemo(() => groupModelOptions(renderedOptions), [renderedOptions]);
  const hasVisibleModels = grouped.length > 0;
  const hasNamedGroups = grouped.some((group) => group.kind === "named");
  const showLoadingState = loading && options.length === 0;
  const showEmptyState = !showLoadingState && !hasVisibleModels && !showRecentOptions;

  return (
    <SearchableMenuList
      query={query}
      onQueryChange={setQuery}
      placeholder="Search models"
      backAriaLabel="Back to provider selection"
      searchbarClassName={searchbarClassName}
      onBack={onBack}
      bodyProps={
        {
          ref: revealSelection ? revealDropdownSelection : undefined,
          "data-testid": "provider-model-list-scroll",
          onScroll: (event) => modelList.onScroll(event.currentTarget),
          onWheel: (event) => modelList.onWheel(event.currentTarget, event.deltaY),
        } as ComponentProps<"div">
      }
    >
      {provider === "copilot" && unavailableMessage ? (
        <CopilotSetupMenuItem className={itemClassName} />
      ) : null}
      <MenuRadioGroup value={selectedValue} onValueChange={onSelect}>
        {showLoadingState ? (
          <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground/70">
            <Spinner className="size-3" />
            <span>Loading models...</span>
          </div>
        ) : null}
        {showRecentOptions && recentOptions ? (
          <MenuGroup>
            <MenuGroupLabel className={groupLabelClassName}>Recently used</MenuGroupLabel>
            {recentOptions.map((modelOption) => (
              <MenuRadioItem
                className={itemClassName}
                key={`recent:${provider}:${modelOptionValue(modelOption)}`}
                value={modelOptionValue(modelOption)}
              >
                <span className={cn("min-w-0", itemLabelClassName)}>{modelOption.name}</span>
                {modelOption.availability === "requires-setup" ? (
                  <span className="ms-auto text-xs text-muted-foreground">{setupLabel}</span>
                ) : null}
                {modelOption.contributorTraining ? <ContributorTrainingBadge /> : null}
              </MenuRadioItem>
            ))}
          </MenuGroup>
        ) : null}
        {showEmptyState ? (
          <div className="px-3 py-4 text-center text-sm text-muted-foreground/60">
            {hasSearchQuery ? `No models match “${query}”` : "No models available"}
          </div>
        ) : hasNamedGroups ? (
          grouped.map((section) => (
            <MenuGroup key={section.kind === "named" ? section.group : "__ungrouped"}>
              {section.kind === "named" ? (
                <MenuGroupLabel className={groupLabelClassName}>{section.group}</MenuGroupLabel>
              ) : null}
              {section.models.map((modelOption) => (
                <MenuRadioItem
                  className={itemClassName}
                  key={`${provider}:${modelOptionValue(modelOption)}`}
                  value={modelOptionValue(modelOption)}
                >
                  <span className={cn("min-w-0", itemLabelClassName)}>{modelOption.name}</span>
                  {modelOption.availability === "requires-setup" ? (
                    <span className="ms-auto text-xs text-muted-foreground">{setupLabel}</span>
                  ) : null}
                  {modelOption.contributorTraining ? <ContributorTrainingBadge /> : null}
                </MenuRadioItem>
              ))}
            </MenuGroup>
          ))
        ) : hasVisibleModels ? (
          <MenuGroup>
            {renderedOptions.map((modelOption) => (
              <MenuRadioItem
                className={itemClassName}
                key={`${provider}:${modelOptionValue(modelOption)}`}
                value={modelOptionValue(modelOption)}
              >
                <span className={cn("min-w-0", itemLabelClassName)}>{modelOption.name}</span>
                {modelOption.availability === "requires-setup" ? (
                  <span className="ms-auto text-xs text-muted-foreground">{setupLabel}</span>
                ) : null}
                {modelOption.contributorTraining ? <ContributorTrainingBadge /> : null}
              </MenuRadioItem>
            ))}
          </MenuGroup>
        ) : null}
      </MenuRadioGroup>
      {provider === "opencodeV2" && options.length === 0 && !loading ? (
        <>
          {unavailableMessage ? (
            <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
              {unavailableMessage}
            </p>
          ) : null}
          {allowOpenCodeSetup ? <OpenCodeSetupMenuItem message={unavailableMessage} /> : null}
        </>
      ) : null}
      {modelList.hasMore ? (
        <Button variant="ghost" size="sm" className="w-full text-xs" onClick={modelList.loadMore}>
          Show more models
        </Button>
      ) : null}
    </SearchableMenuList>
  );
}
