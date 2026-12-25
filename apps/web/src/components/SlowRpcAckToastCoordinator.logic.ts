import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";

import type { SlowRpcAckRequest } from "../rpc/requestLatencyState";

/** Requests that wait for a Git remote or GitHub, not for bigbud. */
const GIT_REMOTE_LABELS: Readonly<Record<string, string>> = {
  [WS_METHODS.gitRefreshStatus]: "Checking git status",
  [WS_METHODS.gitFetch]: "Fetching from git",
  [WS_METHODS.gitPull]: "Pulling from git",
  [WS_METHODS.gitResolvePullRequest]: "Finding the pull request",
  [WS_METHODS.gitPreparePullRequestThread]: "Preparing the pull request",
};

const LABELS: Readonly<Record<string, string>> = {
  ...GIT_REMOTE_LABELS,
  [WS_METHODS.gitListBranches]: "Loading branches",
  [WS_METHODS.serverRefreshProviders]: "Checking providers",
  "orchestration.searchConversationMessages": "Searching chats",
  "orchestration.getSelectedThreadDetail": "Loading the chat",
  "orchestration.getStartupProjectCatalog": "Loading projects",
  "orchestration.getProjectWorktreePaths": "Loading worktrees",
  "orchestration.dispatchCommand": "Sending your request",
};

/** Fallback by area; must be true of both reads and changes, so never "Loading" or "Reading". */
const AREA_LABELS: Readonly<Record<string, string>> = {
  git: "Working with git",
  worktrees: "Working with worktrees",
  terminal: "Working with the terminal",
  projects: "Working with project files",
  orchestration: "Working with chats",
  transfers: "Working with file transfers",
};

function labelFor(tag: string): string {
  return LABELS[tag] ?? AREA_LABELS[tag.split(".", 1)[0]!] ?? "A background request";
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** Says in plain words what is slow; `requests` must not be empty. */
export function describeSlowRequests(requests: ReadonlyArray<Pick<SlowRpcAckRequest, "tag">>) {
  const labels = [...new Set(requests.map((request) => labelFor(request.tag)))];
  const waitsOnGitRemote = requests.every((request) => request.tag in GIT_REMOTE_LABELS);
  const advice = waitsOnGitRemote
    ? "The git remote may be slow or unreachable."
    : "bigbud is still waiting for an answer.";
  if (labels.length === 1) {
    return {
      title: `${labels[0]} is taking longer than usual`,
      description: advice,
      waitsOnGitRemote,
    };
  }
  const [first, second] = labels as [string, string, ...string[]];
  const listed =
    labels.length === 2
      ? `${first} and ${lowerFirst(second)}`
      : `${first}, ${lowerFirst(second)} and ${labels.length - 2} more`;
  return {
    title: "Some things are taking longer than usual",
    description: `${listed}. ${advice}`,
    waitsOnGitRemote,
  };
}
