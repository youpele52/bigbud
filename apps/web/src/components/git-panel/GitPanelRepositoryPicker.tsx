import { CheckIcon, ChevronDownIcon, FolderIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { resolveWorkspaceExecutionTargetId } from "~/lib/providerExecutionTargets";
import { useStore } from "~/stores/main";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

import {
  repositoryKey,
  useRepositoryVerification,
  type PanelRepository,
} from "./GitPanelRepositoryPicker.verification";

export { repositoryKey, type PanelRepository } from "./GitPanelRepositoryPicker.verification";

export function GitPanelRepositoryPicker({
  current,
  workspace,
  onSelect,
}: {
  current: PanelRepository | null;
  workspace: PanelRepository | null;
  onSelect: (repository: PanelRepository) => void;
}) {
  const projects = useStore((store) => store.projects);
  const [open, setOpen] = useState(false);
  const candidates = useMemo(() => {
    const entries = [
      ...projects.flatMap((project) =>
        project.cwd && /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(project.cwd)
          ? [
              {
                cwd: project.cwd,
                executionTargetId: resolveWorkspaceExecutionTargetId(project),
                name: project.name,
                projectId: project.id,
              },
            ]
          : [],
      ),
      ...(workspace ? [workspace] : []),
    ];
    return [...new Map(entries.map((entry) => [repositoryKey(entry), entry])).values()];
  }, [projects, workspace]);
  const verification = useRepositoryVerification(candidates, open);
  const checking = candidates.filter((candidate) => !verification[repositoryKey(candidate)]).length;
  const unavailable = candidates.filter(
    (candidate) => verification[repositoryKey(candidate)] === "unavailable",
  ).length;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger render={<Button variant="ghost" size="xs" aria-label="Switch Git repository" />}>
        <FolderIcon className="size-3 shrink-0" />
        <span className="truncate">{current?.name ?? "Choose repository"}</span>
        <ChevronDownIcon className="size-3 shrink-0" />
      </MenuTrigger>
      <MenuPopup align="start" className="min-w-64">
        {candidates.map((candidate) => {
          const key = repositoryKey(candidate);
          const selected = current !== null && repositoryKey(current) === key;
          const result = verification[key];
          if (result !== "repository") return null;
          return (
            <MenuItem key={key} onClick={() => onSelect(candidate)}>
              <span className="w-4 shrink-0">
                {selected ? <CheckIcon className="size-3" /> : null}
              </span>
              <span className="min-w-0">
                <span className="block truncate">{candidate.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {candidate.executionTargetId ?? "local"} · {candidate.cwd}
                </span>
              </span>
            </MenuItem>
          );
        })}
        {checking > 0 ? (
          <div className="px-2 py-1 text-xs text-muted-foreground">
            Checking {checking} candidates…
          </div>
        ) : null}
        {unavailable > 0 ? (
          <div className="px-2 py-1 text-xs text-muted-foreground">
            {unavailable} candidates unavailable
          </div>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
