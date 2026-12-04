import { Schema } from "effect";
import { IsoDateTime, NonNegativeInt, PositiveInt } from "../core/baseSchemas";
import {
  GitBranch,
  GitBranchStepStatus,
  GitCommitStepStatus,
  GitHostingProvider,
  GitPrStepStatus,
  GitPushStepStatus,
  GitResolvedPullRequest,
  GitRunStackedActionToast,
  GitStackedAction,
  GitStatusPr,
  GitWorktree,
} from "./git.domain";
import { TrimmedNonEmptyStringSchema } from "./git.shared";

export const GitCreateBranchResult = Schema.Struct({
  branch: TrimmedNonEmptyStringSchema,
});
export type GitCreateBranchResult = typeof GitCreateBranchResult.Type;

export const GitRenameBranchResult = Schema.Struct({
  branch: TrimmedNonEmptyStringSchema,
});
export type GitRenameBranchResult = typeof GitRenameBranchResult.Type;

const GitStatusLocalShape = {
  isRepo: Schema.Boolean,
  hostingProvider: Schema.optional(GitHostingProvider),
  hasOriginRemote: Schema.Boolean,
  isDefaultBranch: Schema.Boolean,
  branch: Schema.NullOr(TrimmedNonEmptyStringSchema),
  hasWorkingTreeChanges: Schema.Boolean,
  workingTree: Schema.Struct({
    files: Schema.Array(
      Schema.Struct({
        path: TrimmedNonEmptyStringSchema,
        insertions: NonNegativeInt,
        deletions: NonNegativeInt,
      }),
    ),
    insertions: NonNegativeInt,
    deletions: NonNegativeInt,
  }),
};

const GitStatusRemoteShape = {
  hasUpstream: Schema.Boolean,
  aheadCount: NonNegativeInt,
  behindCount: NonNegativeInt,
  lastFetchAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  pr: Schema.NullOr(GitStatusPr),
};

export const GitStatusLocalResult = Schema.Struct(GitStatusLocalShape);
export type GitStatusLocalResult = typeof GitStatusLocalResult.Type;

export const GitStatusRemoteResult = Schema.Struct(GitStatusRemoteShape);
export type GitStatusRemoteResult = typeof GitStatusRemoteResult.Type;

export const GitStatusResult = Schema.Struct({
  ...GitStatusLocalShape,
  ...GitStatusRemoteShape,
});
export type GitStatusResult = typeof GitStatusResult.Type;

export const GitStatusStreamEvent = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    local: GitStatusLocalResult,
    remote: Schema.NullOr(GitStatusRemoteResult),
  }),
  Schema.TaggedStruct("localUpdated", {
    local: GitStatusLocalResult,
  }),
  Schema.TaggedStruct("remoteUpdated", {
    remote: Schema.NullOr(GitStatusRemoteResult),
  }),
]);
export type GitStatusStreamEvent = typeof GitStatusStreamEvent.Type;

export const GitListBranchesResult = Schema.Struct({
  branches: Schema.Array(GitBranch),
  isRepo: Schema.Boolean,
  hasOriginRemote: Schema.Boolean,
  nextCursor: NonNegativeInt.pipe(Schema.NullOr),
  totalCount: NonNegativeInt,
});
export type GitListBranchesResult = typeof GitListBranchesResult.Type;

export const GitCommitAuthor = Schema.Struct({
  name: TrimmedNonEmptyStringSchema,
  email: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
});
export type GitCommitAuthor = typeof GitCommitAuthor.Type;

export const GitCommitSummary = Schema.Struct({
  sha: TrimmedNonEmptyStringSchema,
  shortSha: TrimmedNonEmptyStringSchema,
  subject: TrimmedNonEmptyStringSchema,
  authors: Schema.Array(GitCommitAuthor),
  authoredAt: IsoDateTime,
  isPushed: Schema.Boolean,
  tags: Schema.Array(TrimmedNonEmptyStringSchema),
});
export type GitCommitSummary = typeof GitCommitSummary.Type;

export const GitCommitFileStat = Schema.Struct({
  path: TrimmedNonEmptyStringSchema,
  /** Rename or copy source path, when Git detected one. */
  oldPath: Schema.optional(TrimmedNonEmptyStringSchema),
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
  /** Git reported the file as binary (no line counts). */
  binary: Schema.optional(Schema.Boolean),
});
export type GitCommitFileStat = typeof GitCommitFileStat.Type;

export const GitListCommitsResult = Schema.Struct({
  commits: Schema.Array(GitCommitSummary),
  nextCursor: NonNegativeInt.pipe(Schema.NullOr),
});
export type GitListCommitsResult = typeof GitListCommitsResult.Type;

export const GitCommitDetails = Schema.Struct({
  sha: TrimmedNonEmptyStringSchema,
  shortSha: TrimmedNonEmptyStringSchema,
  subject: TrimmedNonEmptyStringSchema,
  authors: Schema.Array(GitCommitAuthor),
  authoredAt: IsoDateTime,
  tags: Schema.Array(TrimmedNonEmptyStringSchema),
  body: Schema.String,
  parents: Schema.Array(TrimmedNonEmptyStringSchema),
  /** Changed files only; each file's patch is loaded with `git.getCommitFileDiff`. */
  files: Schema.Array(GitCommitFileStat),
});
export type GitCommitDetails = typeof GitCommitDetails.Type;

export const GitGetCommitDetailsResult = Schema.Struct({
  commit: GitCommitDetails,
});
export type GitGetCommitDetailsResult = typeof GitGetCommitDetailsResult.Type;

/** Per-file patch caps: a too-large file is a typed state, never a failed commit. */
export const GIT_COMMIT_FILE_DIFF_LIMIT_BYTES = 256 * 1024;
export const GIT_COMMIT_FILE_DIFF_LARGE_LIMIT_BYTES = 960 * 1024;

export const GitGetCommitFileDiffResult = Schema.Struct({
  path: TrimmedNonEmptyStringSchema,
  /** The patch, or null when it exceeded `limitBytes`. */
  diff: Schema.NullOr(Schema.String),
  tooLarge: Schema.Boolean,
  limitBytes: NonNegativeInt,
});
export type GitGetCommitFileDiffResult = typeof GitGetCommitFileDiffResult.Type;

export const GitReadWorkingTreeDiffResult = Schema.Struct({
  diff: Schema.String,
});
export type GitReadWorkingTreeDiffResult = typeof GitReadWorkingTreeDiffResult.Type;

export const GitCreateWorktreeResult = Schema.Struct({
  worktree: GitWorktree,
});
export type GitCreateWorktreeResult = typeof GitCreateWorktreeResult.Type;

export const GitResolvePullRequestResult = Schema.Struct({
  pullRequest: GitResolvedPullRequest,
});
export type GitResolvePullRequestResult = typeof GitResolvePullRequestResult.Type;

export const GitPreparePullRequestThreadResult = Schema.Struct({
  pullRequest: GitResolvedPullRequest,
  branch: TrimmedNonEmptyStringSchema,
  worktreePath: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
});
export type GitPreparePullRequestThreadResult = typeof GitPreparePullRequestThreadResult.Type;

export const GitCheckoutResult = Schema.Struct({
  branch: Schema.NullOr(TrimmedNonEmptyStringSchema),
});
export type GitCheckoutResult = typeof GitCheckoutResult.Type;

export const GitRunStackedActionResult = Schema.Struct({
  action: GitStackedAction,
  branch: Schema.Struct({
    status: GitBranchStepStatus,
    name: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  commit: Schema.Struct({
    status: GitCommitStepStatus,
    commitSha: Schema.optional(TrimmedNonEmptyStringSchema),
    subject: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  push: Schema.Struct({
    status: GitPushStepStatus,
    branch: Schema.optional(TrimmedNonEmptyStringSchema),
    upstreamBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    setUpstream: Schema.optional(Schema.Boolean),
  }),
  pr: Schema.Struct({
    status: GitPrStepStatus,
    url: Schema.optional(Schema.String),
    number: Schema.optional(PositiveInt),
    baseBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    headBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    title: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  toast: GitRunStackedActionToast,
});
export type GitRunStackedActionResult = typeof GitRunStackedActionResult.Type;

export const GitPullResult = Schema.Struct({
  status: Schema.Literals(["pulled", "skipped_up_to_date"]),
  branch: TrimmedNonEmptyStringSchema,
  upstreamBranch: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
});
export type GitPullResult = typeof GitPullResult.Type;

export const GitFetchResult = Schema.Struct({
  status: Schema.Literal("fetched"),
});
export type GitFetchResult = typeof GitFetchResult.Type;
