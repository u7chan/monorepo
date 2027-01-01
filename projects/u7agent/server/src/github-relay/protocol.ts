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
