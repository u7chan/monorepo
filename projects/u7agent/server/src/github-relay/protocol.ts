/**
 * BFF と GitHub 中継の契約。中継の役割と検査の理由は docs/github-relay.md を正とする。
 */
import { z } from "zod";

export const GITHUB_RELAY_DEFAULT_PORT = 9419;
export const GITHUB_RELAY_TOKEN_MIN_LENGTH = 16;

const MIB = 1024 * 1024;

export interface GithubRelayLimits {
  /** 受け取る bundle のサイズ */
  bundleBytes: number;
  /** bundle に入れてよいオブジェクト数 */
  objects: number;
  /** コミットで増えるオブジェクトと、変更前後のファイルの、展開後の合計サイズ */
  expandedBytes: number;
  files: number;
  /** 変更前後のファイルの合計行数。中継本体が行に分ける前に確かめる */
  lines: number;
  /** BFF へ渡す、変更後のファイル本文の合計 */
  contentBytes: number;
  diffBytes: number;
  /** base の 1 回の取得で書けるファイルサイズ */
  basePackBytes: number;
  /** 全リポジトリの base のキャッシュの合計 */
  baseCacheBytes: number;
  /** git 1 プロセスの仮想メモリ */
  gitMemoryBytes: number;
  candidates: number;
  /** 同時に受け付ける要求。検査そのものは 1 件ずつ行う */
  pendingRequests: number;
  baseFetchMs: number;
  pushMs: number;
  gitCommandMs: number;
  candidateTtlMs: number;
}

export const GITHUB_RELAY_LIMITS: GithubRelayLimits = {
  bundleBytes: 20 * MIB,
  objects: 10_000,
  expandedBytes: 50 * MIB,
  files: 300,
  lines: 500_000,
  contentBytes: 8 * MIB,
  diffBytes: MIB,
  basePackBytes: 1024 * MIB,
  baseCacheBytes: 2048 * MIB,
  gitMemoryBytes: 2048 * MIB,
  candidates: 20,
  pendingRequests: 4,
  baseFetchMs: 5 * 60_000,
  pushMs: 5 * 60_000,
  gitCommandMs: 60_000,
  candidateTtlMs: 60 * 60_000,
};

const PersonSchema = z.object({ name: z.string(), email: z.string(), date: z.string() });

/** コミットを追加する、作成済みの PR。`base` は PR の取り込み先 */
export const GithubPushTargetSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  base: z.string(),
});

export type GithubPushTarget = z.infer<typeof GithubPushTargetSchema>;

export const GithubCandidateSchema = z.object({
  id: z.uuid(),
  repository: z.object({ id: z.number().int().positive(), owner: z.string(), repo: z.string() }),
  /** `oid` は検査したときの先頭。作成済みの PR へ追加するときは、PR のブランチを指す */
  base: z.object({ name: z.string(), oid: z.string() }),
  target: GithubPushTargetSchema.optional(),
  commit: z.object({
    oid: z.string(),
    parentOid: z.string(),
    message: z.string(),
    author: PersonSchema,
    committer: PersonSchema,
  }),
  files: z.array(
    z.object({
      path: z.string(),
      status: z.enum(["added", "modified", "deleted"]),
      /** git のファイルモード。無い側は `000000` */
      oldMode: z.string(),
      newMode: z.string(),
      additions: z.number().int(),
      deletions: z.number().int(),
    }),
  ),
  diff: z.string(),
  expiresAt: z.string(),
});

export type GithubCandidate = z.infer<typeof GithubCandidateSchema>;
export type GithubCandidateFile = GithubCandidate["files"][number];

/** 作成の応答。`contents` は変更後の全ファイルの本文で、BFF が登録済みの秘密値と照合するためだけに使う */
export const GithubCandidateCreatedSchema = z.object({
  candidate: GithubCandidateSchema,
  contents: z.array(z.string()),
});

export type GithubCandidateCreated = z.infer<typeof GithubCandidateCreatedSchema>;

export const GithubRelayRepositorySchema = z.object({
  id: z.number().int().positive(),
  owner: z.string(),
  repo: z.string(),
  defaultBranch: z.string(),
});

export type GithubRelayRepository = z.infer<typeof GithubRelayRepositorySchema>;

/** BFF が登録した App。中継はメモリにだけ持つ */
export const GithubRelayAppBodySchema = z.object({ appId: z.string().min(1), privateKey: z.string().min(1) });

export const GithubRelayAppStateSchema = z.object({
  /** `githubAppFingerprint` の値。未登録は null */
  fingerprint: z.string().nullable(),
});

export const GithubRelayAppCheckSchema = z.object({
  slug: z.string(),
  repositories: z.array(GithubRelayRepositorySchema),
  /** インストールや権限の問題。App 自体は認証できている */
  problem: z.string().nullable(),
  /** Issue を操作できるか。できなくても、ほかの機能は使える */
  issues: z.boolean(),
});

export type GithubRelayAppCheck = z.infer<typeof GithubRelayAppCheckSchema>;

/** GitHub の上限 */
const PULL_REQUEST_TITLE_LENGTH = 256;
const PULL_REQUEST_BODY_LENGTH = 65_536;

export const GithubPullRequestTextSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(PULL_REQUEST_TITLE_LENGTH)
    .refine((value) => !/\p{Cc}/u.test(value)),
  body: z.string().max(PULL_REQUEST_BODY_LENGTH),
});

export type GithubPullRequestText = z.infer<typeof GithubPullRequestTextSchema>;

/**
 * 公開状態: `prepared` (未書込) / `pushing`・`creating_pull_request` (書込中) / `pushed` (ブランチ公開済、PR は未作成か作成を確認できない)
 * / `completed` (PR 作成済。作成済みの PR への追加では push 済) / `failed` (何も未公開) / `needs_check` (公開されたか判断できない)。
 */
export const GithubPublicationSchema = z.object({
  /** 候補の ID と同じ。1 つの候補は 1 回だけ公開できる */
  id: z.uuid(),
  stage: z.enum(["prepared", "pushing", "pushed", "creating_pull_request", "completed", "failed", "needs_check"]),
  repository: GithubCandidateSchema.shape.repository,
  base: GithubCandidateSchema.shape.base,
  target: GithubCandidateSchema.shape.target,
  commitOid: z.string(),
  branch: z.string(),
  title: z.string(),
  body: z.string(),
  pullRequest: z.object({ number: z.number().int().positive(), url: z.string() }).nullable(),
  /** 完了していない理由と対処 */
  error: z.string().nullable(),
  /** 確認した内容のコミットが、GitHub のブランチにあることを一度でも確かめた。後でブランチが消えても戻さない */
  published: z.boolean(),
  /** GitHub への書き込みを始めた時刻 */
  pushStartedAt: z.string().nullable(),
  updatedAt: z.string(),
});

export type GithubPublication = z.infer<typeof GithubPublicationSchema>;

const GithubAuthorSchema = z.object({
  login: z.string(),
  bot: z.boolean(),
  /** リポジトリとの関係。`OWNER` / `MEMBER` / `COLLABORATOR` / `CONTRIBUTOR` / `NONE` など */
  association: z.string(),
});

export type GithubAuthor = z.infer<typeof GithubAuthorSchema>;

/** 読み取った PR の見出し */
const GithubPullRequestSummarySchema = z.object({
  repository: z.string(),
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  author: GithubAuthorSchema,
  headOid: z.string(),
  updatedAt: z.string(),
});

export const GithubPullRequestContentSchema = GithubPullRequestSummarySchema.extend({
  body: z.string(),
  base: z.object({ name: z.string(), oid: z.string() }),
  /** `repository` は fork が消えていれば null */
  head: z.object({ name: z.string(), repository: z.string().nullable() }),
  /** GitHub が数えた件数。`files` より多ければ、一覧が GitHub の上限で切れている */
  changedFiles: z.number().int(),
  files: z.array(
    z.object({
      path: z.string(),
      previousPath: z.string().nullable(),
      status: z.string(),
      additions: z.number().int(),
      deletions: z.number().int(),
      /** バイナリと大きすぎる差分は null */
      patch: z.string().nullable(),
    }),
  ),
});

export type GithubPullRequestContent = z.infer<typeof GithubPullRequestContentSchema>;

/** ID は 32 bit を超えるので文字列で持つ */
const GithubCommentSchema = z.object({
  id: z.string(),
  url: z.string(),
  author: GithubAuthorSchema,
  body: z.string(),
  createdAt: z.string(),
});

const GithubReviewThreadSchema = z.object({
  path: z.string(),
  /** 今の差分での行。古くなった指摘とファイル全体への指摘では null */
  line: z.number().int().nullable(),
  startLine: z.number().int().nullable(),
  originalLine: z.number().int().nullable(),
  originalStartLine: z.number().int().nullable(),
  /** `LEFT` は変更前の行 */
  side: z.string(),
  resolved: z.boolean(),
  outdated: z.boolean(),
  diffHunk: z.string(),
  /** 先頭が指摘で、残りは返信。返信は先頭の ID に付ける */
  comments: z.array(GithubCommentSchema),
});

export type GithubReviewThread = z.infer<typeof GithubReviewThreadSchema>;

export const GithubPullRequestCommentsSchema = GithubPullRequestSummarySchema.extend({
  threads: z.array(GithubReviewThreadSchema),
  comments: z.array(GithubCommentSchema),
  reviews: z.array(
    GithubCommentSchema.extend({
      createdAt: z.string().nullable(),
      state: z.string(),
      commitOid: z.string().nullable(),
    }),
  ),
});

export type GithubPullRequestComments = z.infer<typeof GithubPullRequestCommentsSchema>;

/** Issue の状態。閉じた理由まで含める。GitHub に理由の記録が無ければ `completed` とみなす */
export const GithubIssueStateSchema = z.enum(["open", "completed", "not_planned", "duplicate"]);

export type GithubIssueState = z.infer<typeof GithubIssueStateSchema>;

const GithubIssueSummarySchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  state: GithubIssueStateSchema,
  labels: z.array(z.string()),
  author: GithubAuthorSchema,
  updatedAt: z.string(),
});

export const GithubIssueContentSchema = GithubIssueSummarySchema.extend({
  repository: z.string(),
  body: z.string(),
  locked: z.boolean(),
  createdAt: z.string(),
  comments: z.array(GithubCommentSchema),
});

export type GithubIssueContent = z.infer<typeof GithubIssueContentSchema>;

export const GITHUB_ISSUE_SEARCH_LIMITS = { results: 50, queryLength: 150, labels: 5 } as const;

export const GithubIssueSearchSchema = z.object({
  repository: z.string(),
  /** GitHub が数えた件数。`issues` より多ければ、残りは返していない */
  total: z.number().int(),
  /** GitHub が時間切れで、探し終えていない */
  incomplete: z.boolean(),
  issues: z.array(GithubIssueSummarySchema.extend({ comments: z.number().int() })),
});

export type GithubIssueSearch = z.infer<typeof GithubIssueSearchSchema>;

/** 投稿先。Issue と PR は同じ番号の並びにあり、`issue` が無いものは PR */
export const GithubPostTargetSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  issue: z.literal(true).optional(),
});

export type GithubPostTarget = z.infer<typeof GithubPostTargetSchema>;

export const GITHUB_COMMENT_LIMITS = { comments: 30, totalLength: 100_000 } as const;

export const GithubCommentPostBodySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number().int().positive().max(999_999_999),
  /** `number` が Issue の番号 */
  issue: z.literal(true).optional(),
  comments: z.array(
    z.object({
      /** 返信するインラインコメントの ID。省くと PR 全体へのコメント */
      replyTo: z
        .string()
        .regex(/^[1-9]\d{0,14}$/)
        .optional(),
      body: z.string(),
    }),
  ),
});

export type GithubCommentPostBody = z.infer<typeof GithubCommentPostBodySchema>;

/** 返信先のスレッドの先頭 */
export const GithubCommentTargetSchema = z.object({
  id: z.string(),
  url: z.string(),
  author: z.string(),
  path: z.string(),
  /** ファイル全体への指摘では null */
  line: z.number().int().nullable(),
  excerpt: z.string(),
});

/**
 * 1 件の状態: `waiting` (未着手) / `posting` (書込中) / `posted` / `not_posted` (投稿していない)
 * / `needs_check` (投稿できたか判断できない)
 */
export const GithubCommentStateSchema = z.object({
  status: z.enum(["waiting", "posting", "posted", "not_posted", "needs_check"]),
  url: z.string().nullable(),
  error: z.string().nullable(),
});

export type GithubCommentState = z.infer<typeof GithubCommentStateSchema>;

/** 1 つの PR か Issue へまとめて投稿するコメント。固定してから 1 回だけ実行できる */
export const GithubCommentPostSchema = z.object({
  id: z.uuid(),
  stage: z.enum(["prepared", "posting", "finished"]),
  repository: GithubCandidateSchema.shape.repository,
  /** Issue へのコメントでも、この名前で持つ。変えると、保存済みの記録とカードを読めなくなる */
  pullRequest: GithubPostTargetSchema,
  items: z.array(
    GithubCommentStateSchema.extend({
      body: z.string(),
      replyTo: GithubCommentTargetSchema.nullable(),
      /** GitHub への書き込みを始めた時刻 */
      startedAt: z.string().nullable(),
    }),
  ),
  /** 承認を待つ期限 */
  expiresAt: z.string(),
  updatedAt: z.string(),
});

export type GithubCommentPost = z.infer<typeof GithubCommentPostSchema>;

export const GITHUB_REVIEW_LIMITS = { comments: 50, totalLength: 100_000 } as const;

const ReviewLineSchema = z.number().int().positive().max(999_999_999);

export const GithubReviewPostBodySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number().int().positive().max(999_999_999),
  /** レビューした PR の先頭。今の先頭と違えば断る */
  commitOid: z.string().regex(/^[0-9a-f]{40}$/),
  body: z.string(),
  comments: z.array(
    z.object({
      path: z.string(),
      /** `LEFT` は変更前、`RIGHT` は変更後の行番号 */
      side: z.enum(["LEFT", "RIGHT"]),
      line: ReviewLineSchema,
      /** 複数行への指摘の最初の行。`line` は最後の行になる */
      startLine: ReviewLineSchema.optional(),
      body: z.string(),
    }),
  ),
});

export type GithubReviewPostBody = z.infer<typeof GithubReviewPostBodySchema>;

/** 位置を確かめた指摘 */
export const GithubReviewCommentSchema = z.object({
  path: z.string(),
  side: z.enum(["LEFT", "RIGHT"]),
  line: z.number().int(),
  /** 1 行だけの指摘では null */
  startLine: z.number().int().nullable(),
  /** 対象の行。差分の記号を行頭に残す */
  excerpt: z.string(),
  body: z.string(),
});

/** 1 つのレビュー。全体で 1 回の書き込みなので、状態も 1 つ。`waiting` は承認待ち */
export const GithubReviewPostSchema = GithubCommentStateSchema.extend({
  id: z.uuid(),
  repository: GithubCandidateSchema.shape.repository,
  pullRequest: GithubCommentPostSchema.shape.pullRequest,
  commitOid: z.string(),
  body: z.string(),
  comments: z.array(GithubReviewCommentSchema),
  /** GitHub への書き込みを始めた時刻 */
  startedAt: z.string().nullable(),
  expiresAt: z.string(),
  updatedAt: z.string(),
});

export type GithubReviewPost = z.infer<typeof GithubReviewPostSchema>;

/** 閉じた理由のうち、投稿で指定できるもの。`duplicate` は重複先の指定も要るので受け付けない */
const IssueStateInputSchema = z.enum(["open", "completed", "not_planned"]);

const IssueRepositorySchema = z.object({ owner: z.string(), repo: z.string() });

export const GithubIssuePostBodySchema = z.discriminatedUnion("action", [
  IssueRepositorySchema.extend({
    action: z.literal("create"),
    title: GithubPullRequestTextSchema.shape.title,
    body: GithubPullRequestTextSchema.shape.body,
    labels: z.array(z.string()).max(100),
  }),
  IssueRepositorySchema.extend({
    action: z.literal("update"),
    number: z.number().int().positive().max(999_999_999),
    /** 読んだときの最終更新。今と違えば、古い内容での上書きになるので断る */
    readAt: z.string(),
    /** 以下は、省くと変えない */
    title: GithubPullRequestTextSchema.shape.title.optional(),
    body: GithubPullRequestTextSchema.shape.body.optional(),
    /** 変更後の全部 */
    labels: z.array(z.string()).max(100).optional(),
    state: IssueStateInputSchema.optional(),
  }),
]);

export type GithubIssuePostBody = z.infer<typeof GithubIssuePostBodySchema>;

/** Issue の起票か更新。1 回の書き込みなので、状態も 1 つ。`waiting` は承認待ち */
export const GithubIssuePostSchema = GithubCommentStateSchema.extend({
  id: z.uuid(),
  repository: GithubCandidateSchema.shape.repository,
  /** 更新する Issue。起票では null */
  issue: GithubPostTargetSchema.nullable(),
  /** 書き込む項目。更新で変えないものは null */
  title: z.string().nullable(),
  body: z.string().nullable(),
  labels: z.array(z.string()).nullable(),
  state: IssueStateInputSchema.nullable(),
  /** 更新する前の内容。起票では null */
  before: z
    .object({
      title: z.string(),
      body: z.string(),
      labels: z.array(z.string()),
      state: GithubIssueStateSchema,
      updatedAt: z.string(),
    })
    .nullable(),
  /** GitHub への書き込みを始めた時刻 */
  startedAt: z.string().nullable(),
  expiresAt: z.string(),
  updatedAt: z.string(),
});

export type GithubIssuePost = z.infer<typeof GithubIssuePostSchema>;

/** 送った内容を直せば通る拒否。`message` は理由と対処で、エージェントへそのまま返す */
export class GithubRelayRejection extends Error {
  readonly statusCode = 422;
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GithubRelayRejection";
  }
}

export const PUSH_COMMIT_HINT =
  "作成済みの PR へは、1 回に 1 コミットだけ追加できます。`git fetch origin <PR のブランチ>` で PR の最新を取得し、" +
  "`git rebase FETCH_HEAD` のあと `git reset --soft FETCH_HEAD` と `git commit` で、その上の 1 コミットにまとめてください";

export const ONE_COMMIT_HINT =
  "1 つの PR は 1 コミットに限ります。取り込み先の最新を `git fetch origin <base>` で取得し、" +
  "`git rebase origin/<base>` のあと `git reset --soft origin/<base>` と `git commit` で 1 つにまとめてください";
