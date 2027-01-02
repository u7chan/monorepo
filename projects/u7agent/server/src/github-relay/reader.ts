/**
 * PR と Issue の内容と、付いたコメントの読み取り。全ページを読み、読み切れなければ欠けたまま返さずに失敗させる。
 * 対象は App で選ばれた公開リポジトリだけで、トークンには PR か Issue の読み取りだけを付ける。
 */
import { z } from "zod";
import { httpError } from "../errors";
import type { GithubApp } from "./github-app";
import {
  GITHUB_ISSUE_SEARCH_LIMITS,
  GithubIssueStateSchema,
  GithubRelayRejection,
  type GithubAuthor,
  type GithubIssueContent,
  type GithubIssueSearch,
  type GithubIssueState,
  type GithubPullRequestComments,
  type GithubPullRequestContent,
  type GithubReviewThread,
} from "./protocol";

export const PAGE_SIZE = 100;
/** 1 件ずつコメントを抱えるので、GraphQL の点数の上限に収める */
const THREAD_PAGE_SIZE = 50;
const MAX_PAGES = 50;
/** 差分の合計。超えた分は本文だけを省き、ファイルの行は残す */
const MAX_PATCH_CHARS = 4 * 1024 * 1024;

const UserSchema = z.object({ login: z.string(), type: z.string() }).nullable();

const PullRequestSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  draft: z.boolean().optional(),
  merged: z.boolean(),
  user: UserSchema,
  author_association: z.string(),
  updated_at: z.string(),
  changed_files: z.number().int(),
  head: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  base: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ id: z.number(), private: z.boolean() }) }),
});

export const PullRequestFileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  patch: z.string().optional(),
});

const IssueCommentSchema = z.object({
  id: z.number().int(),
  html_url: z.string(),
  user: UserSchema,
  author_association: z.string(),
  body: z.string().nullish(),
  created_at: z.string(),
});

export const IssueSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.string().startsWith("https://github.com/"),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  state_reason: z.string().nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().nullish() })])),
  locked: z.boolean(),
  user: UserSchema,
  author_association: z.string().default("NONE"),
  comments: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
  /** PR も Issue として返る */
  pull_request: z.unknown().optional(),
});

export type RawIssue = z.infer<typeof IssueSchema>;

const IssueSearchSchema = z.object({
  total_count: z.number().int(),
  incomplete_results: z.boolean(),
  items: z.array(IssueSchema.extend({ repository_url: z.string() })),
});

const ReviewSchema = z.object({
  id: z.number().int(),
  html_url: z.string(),
  user: UserSchema,
  author_association: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  commit_id: z.string().nullish(),
  submitted_at: z.string().nullish(),
});

const PageInfoSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });

const ThreadCommentSchema = z.object({
  fullDatabaseId: z.union([z.string(), z.number()]).transform(String),
  author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
  authorAssociation: z.string(),
  body: z.string(),
  createdAt: z.string(),
  url: z.string(),
  diffHunk: z.string(),
});

const ThreadCommentsSchema = z.object({ pageInfo: PageInfoSchema, nodes: z.array(ThreadCommentSchema) });

const ThreadSchema = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string(),
  line: z.number().int().nullable(),
  startLine: z.number().int().nullable(),
  originalLine: z.number().int().nullable(),
  originalStartLine: z.number().int().nullable(),
  diffSide: z.string(),
  comments: ThreadCommentsSchema,
});

const ThreadPageSchema = z.object({
  repository: z.object({
    pullRequest: z.object({
      reviewThreads: z.object({ pageInfo: PageInfoSchema, nodes: z.array(ThreadSchema) }),
    }),
  }),
});

const CommentPageSchema = z.object({ node: z.object({ comments: ThreadCommentsSchema }) });

const COMMENT_FIELDS = `pageInfo { hasNextPage endCursor }
  nodes { fullDatabaseId author { login __typename } authorAssociation body createdAt url diffHunk }`;

const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviewThreads(first: ${THREAD_PAGE_SIZE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id isResolved isOutdated path line startLine originalLine originalStartLine diffSide
        comments(first: ${PAGE_SIZE}) { ${COMMENT_FIELDS} }
      }
    }
  } }
}`;

const THREAD_COMMENTS_QUERY = `query($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequestReviewThread { comments(first: ${PAGE_SIZE}, after: $after) { ${COMMENT_FIELDS} } } }
}`;

export interface GithubReadTarget {
  owner: string;
  repo: string;
  number: number;
  signal?: AbortSignal | undefined;
}

export interface GithubIssueQuery {
  owner: string;
  repo: string;
  /** 探す語。空白で区切り、すべてを含むものを探す */
  query: string;
  state: "open" | "closed" | "all";
  labels: string[];
  signal?: AbortSignal | undefined;
}

export interface GithubReader {
  issue(target: GithubReadTarget): Promise<GithubIssueContent>;
  searchIssues(query: GithubIssueQuery): Promise<GithubIssueSearch>;
  pullRequest(target: GithubReadTarget): Promise<GithubPullRequestContent>;
  comments(target: GithubReadTarget): Promise<GithubPullRequestComments>;
}

type RawUser = z.infer<typeof UserSchema>;
type RawThread = z.infer<typeof ThreadSchema>;

/** 退会した利用者は null で届く */
const authorOf = (user: RawUser, association: string): GithubAuthor => ({
  login: user?.login ?? "ghost",
  bot: user?.type === "Bot",
  association,
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw httpError(502, "GitHub の応答が不正です");
  return parsed.data;
}

function tooMany(action: string): Error {
  return httpError(502, `${action}に失敗しました（件数が多すぎて、すべてを読めません）`);
}

function threadOf(raw: RawThread, comments: RawThread["comments"]["nodes"]): GithubReviewThread {
  return {
    path: raw.path,
    line: raw.line,
    startLine: raw.startLine,
    originalLine: raw.originalLine,
    originalStartLine: raw.originalStartLine,
    side: raw.diffSide,
    resolved: raw.isResolved,
    outdated: raw.isOutdated,
    diffHunk: comments[0]?.diffHunk ?? "",
    comments: comments.map((item) => ({
      id: item.fullDatabaseId,
      url: item.url,
      author: authorOf(
        item.author && { login: item.author.login, type: item.author.__typename },
        item.authorAssociation,
      ),
      body: item.body,
      createdAt: item.createdAt,
    })),
  };
}

type ReadApp = Pick<GithubApp, "listRepositories" | "requireRepository" | "repositoryToken" | "request">;

/** App で選ばれた公開リポジトリを、読み取り専用のトークンで読めるようにする */
export async function openRepository(
  app: ReadApp,
  { owner, repo, signal }: Omit<GithubReadTarget, "number">,
  permission: "pull_requests" | "issues",
) {
  const repositories = await app.listRepositories(signal);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const repository = repositories.find((item) => same(item.owner, owner) && same(item.repo, repo));
  if (!repository) {
    const names = repositories.map((item) => `${item.owner}/${item.repo}`).join("、") || "なし";
    throw httpError(
      403,
      `${owner}/${repo} は、GitHub App で選ばれた公開リポジトリではありません（使えるもの: ${names}）`,
    );
  }
  const token = await app.repositoryToken(repository.id, { [permission]: "read" }, signal);
  const root = `/repos/${repository.owner}/${repository.repo}`;
  const readAll = async <T>(action: string, path: string, schema: z.ZodType<T>): Promise<T[]> => {
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const query = `${path.includes("?") ? "&" : "?"}per_page=${PAGE_SIZE}&page=${page}`;
      const batch = parse(z.array(schema), await app.request(action, `${root}${path}${query}`, token, { signal }));
      items.push(...batch);
      if (batch.length < PAGE_SIZE) return items;
    }
    throw tooMany(action);
  };
  return { repository, root, token, readAll };
}

export type OpenRepository = Awaited<ReturnType<typeof openRepository>>;

/** PR を開く。続きは同じトークンで読む */
export async function openPullRequest(app: ReadApp, { owner, repo, number, signal }: GithubReadTarget) {
  const opened = await openRepository(app, { owner, repo, signal }, "pull_requests");
  const { repository, root, token } = opened;
  const notFound = `PR #${number} が ${repository.owner}/${repository.repo} にありません`;
  const found = await app.request("PR の取得", `${root}/pulls/${number}`, token, { signal, notFound });
  const pull = parse(PullRequestSchema, found);
  const requirePublic = ({ base }: typeof pull) => {
    if (base.repo.private || base.repo.id !== repository.id) {
      throw httpError(403, `${repository.owner}/${repository.repo} は非公開のため使えません`);
    }
  };
  requirePublic(pull);

  /** 読む間に非公開へ変わるか、PR が変わってページの境目がずれていれば、読んだものを渡さない */
  const confirm = async <T>(content: T): Promise<T> => {
    await app.requireRepository(repository, signal);
    const now = parse(
      PullRequestSchema,
      await app.request("PR の取得", `${root}/pulls/${number}`, token, { signal, notFound }),
    );
    requirePublic(now);
    const same = now.head.sha === pull.head.sha && now.base.sha === pull.base.sha && now.updated_at === pull.updated_at;
    if (!same) throw httpError(409, "読んでいる間に PR が更新されました。もう一度読んでください");
    return content;
  };
  const summary = {
    repository: `${repository.owner}/${repository.repo}`,
    number: pull.number,
    url: pull.html_url,
    title: pull.title,
    state: pull.merged ? ("merged" as const) : pull.state === "open" ? ("open" as const) : ("closed" as const),
    draft: pull.draft === true,
    author: authorOf(pull.user, pull.author_association),
    headOid: pull.head.sha,
    updatedAt: pull.updated_at,
  };
  return { ...opened, pull, summary, confirm };
}

export function issueStateOf({ state, state_reason }: Pick<RawIssue, "state" | "state_reason">): GithubIssueState {
  return state === "open" ? "open" : GithubIssueStateSchema.exclude(["open"]).catch("completed").parse(state_reason);
}

export const issueLabelsOf = ({ labels }: Pick<RawIssue, "labels">): string[] =>
  labels.flatMap((label) => (typeof label === "string" ? label : (label.name ?? [])));

const issueSummary = (issue: RawIssue) => ({
  number: issue.number,
  url: issue.html_url,
  title: issue.title,
  state: issueStateOf(issue),
  labels: issueLabelsOf(issue),
  author: authorOf(issue.user, issue.author_association),
  updatedAt: issue.updated_at,
});

/** Issue を開く。PR の番号なら断る */
export async function openIssue(app: ReadApp, { owner, repo, number, signal }: GithubReadTarget) {
  const opened = await openRepository(app, { owner, repo, signal }, "issues");
  const { repository, root, token } = opened;
  const name = `${repository.owner}/${repository.repo}`;
  const notFound = `Issue #${number} が ${name} にありません`;
  const read = async () => {
    const found = await app.request("Issue の取得", `${root}/issues/${number}`, token, { signal, notFound });
    return parse(IssueSchema, found);
  };
  const issue = await read();
  if (issue.pull_request) {
    throw new GithubRelayRejection("pull_request", `${name} の #${number} は Issue ではなく PR です`);
  }
  return {
    ...opened,
    issue,
    summary: { ...issueSummary(issue), repository: name },
    /** 読む間に非公開へ変わるか、Issue が更新されていれば、読んだものを渡さない */
    async confirm<T>(content: T): Promise<T> {
      await app.requireRepository(repository, signal);
      if ((await read()).updated_at !== issue.updated_at) {
        throw httpError(409, "読んでいる間に Issue が更新されました。もう一度読んでください");
      }
      return content;
    },
  };
}

/** 語を引用符で囲み、`repo:` や `OR` を検索の指定として働かせない。別のリポジトリまで探せてしまう */
function searchQueryOf(repository: string, { query, state, labels }: GithubIssueQuery): string {
  const literal = (text: string) => `"${text.replaceAll(/["\\\p{Cc}]/gu, " ").trim()}"`;
  const words = query.split(/[\s"\\]+/u).filter((word) => word !== "");
  return [
    `repo:${repository}`,
    "is:issue",
    ...(state === "all" ? [] : [`is:${state}`]),
    ...labels.map((label) => `label:${literal(label)}`),
    ...words.map(literal),
  ].join(" ");
}

export function createGithubReader(app: ReadApp & Pick<GithubApp, "graphql">): GithubReader {
  const readThreads = async (
    { owner, repo }: { owner: string; repo: string },
    number: number,
    token: string,
    signal: AbortSignal | undefined,
  ): Promise<GithubReviewThread[]> => {
    const action = "インラインコメントの取得";
    const restOf = async (thread: RawThread) => {
      const comments = [...thread.comments.nodes];
      let { pageInfo } = thread.comments;
      for (let page = 1; pageInfo.hasNextPage; page += 1) {
        if (page >= MAX_PAGES) throw tooMany(action);
        const variables = { id: thread.id, after: pageInfo.endCursor };
        const next = parse(
          CommentPageSchema,
          await app.graphql(action, THREAD_COMMENTS_QUERY, variables, token, signal),
        );
        comments.push(...next.node.comments.nodes);
        ({ pageInfo } = next.node.comments);
      }
      return comments;
    };
    const threads: GithubReviewThread[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data = await app.graphql(action, THREADS_QUERY, { owner, repo, number, after }, token, signal);
      const { nodes, pageInfo } = parse(ThreadPageSchema, data).repository.pullRequest.reviewThreads;
      for (const thread of nodes) threads.push(threadOf(thread, await restOf(thread)));
      if (!pageInfo.hasNextPage) return threads;
      after = pageInfo.endCursor;
    }
    throw tooMany(action);
  };

  const commentOf = (item: z.infer<typeof IssueCommentSchema>) => ({
    id: String(item.id),
    url: item.html_url,
    author: authorOf(item.user, item.author_association),
    body: item.body ?? "",
    createdAt: item.created_at,
  });

  return {
    async issue(target) {
      const { issue, summary, readAll, confirm } = await openIssue(app, target);
      const comments = await readAll("コメントの取得", `/issues/${target.number}/comments`, IssueCommentSchema);
      return confirm({
        ...summary,
        body: issue.body ?? "",
        locked: issue.locked,
        createdAt: issue.created_at,
        comments: comments.map(commentOf),
      });
    },

    async searchIssues(input) {
      const { signal } = input;
      const { repository, token, root } = await openRepository(app, input, "issues");
      const name = `${repository.owner}/${repository.repo}`;
      const query = new URLSearchParams({
        q: searchQueryOf(name, input),
        per_page: String(GITHUB_ISSUE_SEARCH_LIMITS.results),
        ...(input.query.trim() === "" ? { sort: "updated" } : {}),
      });
      const found = parse(
        IssueSearchSchema,
        await app.request("Issue の検索", `/search/issues?${query}`, token, { signal }),
      );
      await app.requireRepository(repository, signal);
      const own = (url: string) => url.toLowerCase().endsWith(root.toLowerCase());
      return {
        repository: name,
        total: found.total_count,
        incomplete: found.incomplete_results,
        issues: found.items
          .filter((item) => own(item.repository_url) && !item.pull_request)
          .map((item) => ({ ...issueSummary(item), comments: item.comments })),
      };
    },

    async pullRequest(target) {
      const { pull, summary, readAll, confirm } = await openPullRequest(app, target);
      const files = await readAll("変更ファイルの取得", `/pulls/${target.number}/files`, PullRequestFileSchema);
      let remaining = MAX_PATCH_CHARS;
      return confirm({
        ...summary,
        body: pull.body ?? "",
        base: { name: pull.base.ref, oid: pull.base.sha },
        head: { name: pull.head.ref, repository: pull.head.repo?.full_name ?? null },
        changedFiles: pull.changed_files,
        files: files.map(({ filename, previous_filename, status, additions, deletions, patch }) => {
          const fits = patch !== undefined && patch.length <= remaining;
          if (fits) remaining -= patch.length;
          return {
            path: filename,
            previousPath: previous_filename ?? null,
            status,
            additions,
            deletions,
            patch: fits ? patch : null,
          };
        }),
      });
    },

    async comments(target) {
      const { repository, token, summary, readAll, confirm } = await openPullRequest(app, target);
      const { number, signal } = target;
      const [threads, comments, reviews] = await Promise.all([
        readThreads(repository, number, token, signal),
        readAll("全体コメントの取得", `/issues/${number}/comments`, IssueCommentSchema),
        readAll("レビューの取得", `/pulls/${number}/reviews`, ReviewSchema),
      ]);
      return confirm({
        ...summary,
        threads,
        comments: comments.map(commentOf),
        reviews: reviews.map((item) => ({
          id: String(item.id),
          url: item.html_url,
          author: authorOf(item.user, item.author_association),
          body: item.body ?? "",
          createdAt: item.submitted_at ?? null,
          state: item.state,
          commitOid: item.commit_id ?? null,
        })),
      });
    },
  };
}
