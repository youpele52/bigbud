function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findStaleDevElectronPids(listing, electronPath, marker, entryPoint, currentPid) {
  const invocation = new RegExp(
    `^${escapeRegExp(electronPath)}\\s+--no-deprecation\\s+${escapeRegExp(marker)}\\s+${escapeRegExp(entryPoint)}(?:\\s|$)`,
  );
  const pids = [];

  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;

    const pid = Number(match[1]);
    if (pid !== currentPid && invocation.test(match[2])) {
      pids.push(pid);
    }
  }

  return pids;
}
