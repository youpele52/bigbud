import type { ThreadTerminalGroup } from "../../models/types";

export function resolveTerminalGroups(
  normalizedTerminalIds: readonly string[],
  resolvedActiveTerminalId: string,
  terminalGroups: readonly ThreadTerminalGroup[],
): ThreadTerminalGroup[] {
  const validTerminalIdSet = new Set(normalizedTerminalIds);
  const assignedTerminalIds = new Set<string>();
  const usedGroupIds = new Set<string>();
  const nextGroups: ThreadTerminalGroup[] = [];

  const assignUniqueGroupId = (groupId: string): string => {
    if (!usedGroupIds.has(groupId)) {
      usedGroupIds.add(groupId);
      return groupId;
    }
    let suffix = 2;
    while (usedGroupIds.has(`${groupId}-${suffix}`)) {
      suffix += 1;
    }
    const uniqueGroupId = `${groupId}-${suffix}`;
    usedGroupIds.add(uniqueGroupId);
    return uniqueGroupId;
  };

  for (const terminalGroup of terminalGroups) {
    const nextTerminalIds = [
      ...new Set(terminalGroup.terminalIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    ].filter((terminalId) => {
      if (!validTerminalIdSet.has(terminalId)) return false;
      if (assignedTerminalIds.has(terminalId)) return false;
      return true;
    });
    if (nextTerminalIds.length === 0) continue;

    for (const terminalId of nextTerminalIds) {
      assignedTerminalIds.add(terminalId);
    }

    const baseGroupId =
      terminalGroup.id.trim().length > 0
        ? terminalGroup.id.trim()
        : `group-${nextTerminalIds[0] ?? ""}`;
    nextGroups.push({
      id: assignUniqueGroupId(baseGroupId),
      layout: terminalGroup.layout,
      terminalIds: nextTerminalIds,
    });
  }

  for (const terminalId of normalizedTerminalIds) {
    if (assignedTerminalIds.has(terminalId)) continue;
    nextGroups.push({
      id: assignUniqueGroupId(`group-${terminalId}`),
      terminalIds: [terminalId],
    });
  }

  if (nextGroups.length > 0) {
    return nextGroups;
  }

  return [
    {
      id: `group-${resolvedActiveTerminalId}`,
      terminalIds: [resolvedActiveTerminalId],
    },
  ];
}
