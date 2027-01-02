/**
 * インラインコメント付きのレビューの投稿。位置は承認を求める前に差分で確かめ、レビューしたコミットから
 * PR が進んでいれば投稿しない。考え方は docs/github-relay.md#レビューの投稿 を正とする。
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { GithubRefusal, type GithubApp } from "./github-app";
import { patchLines } from "./patch";
import {
  canStillArrive,
  createPostRecords,
  LOOKUP_ATTEMPTS,
  LOOKUP_DELAY_MS,
  normalizedText,
  NOT_FOUND,
  openRecorded,
  POST_BODY_LENGTH,
  readOwnPosts,
  UNCONFIRMED,
} from "./post-records";
import {
  GITHUB_REVIEW_LIMITS,
  GithubRelayRejection,
  GithubReviewPostBodySchema,
  GithubReviewPostSchema,
  type GithubReviewPost,
  type GithubReviewPostBody,
} from "./protocol";
import { publicMessage } from "./publications";
import { openPullRequest, PullRequestFileSchema } from "./reader";
import { detectSecretContent } from "./secret-content";

const EXCERPT_LENGTH = 4000;

const CreatedSchema = z.object({ html_url: z.string().startsWith("https://github.com/") });
const ListedSchema = z.object({
  user: z.object({ login: z.string(), type: z.string() }).nullable(),
  body: z.string().nullish(),
  html_url: z.string(),
  commit_id: z.string().nullish(),
});

type Input = GithubReviewPostBody["comments"][number];
type Located = GithubReviewPost["comments"][number];
type ChangedFile = z.infer<typeof PullRequestFileSchema>;

const reject = (message: string, code = "invalid_review") => new GithubRelayRejection(code, message);

function parseBody(value: unknown): GithubReviewPostBody {
  const parsed = GithubReviewPostBodySchema.safeParse(value);
  if (!parsed.success) {
    throw reject("リポジトリ、PR の番号、コミット（40 桁）、指摘の位置のどれかの指定が不正です");
  }
  const { body, comments } = parsed.data;
  const { comments: count, totalLength } = GITHUB_REVIEW_LIMITS;
  const total = comments.reduce((sum, item) => sum + item.body.length, body.length);
  if (comments.length === 0 || comments.length > count || total > totalLength) {
    throw reject(`指摘は 1〜${count} 件、本文との合計で ${totalLength} 文字までです`);
  }
  for (const [index, text] of [body, ...comments.map((item) => item.body)].entries()) {
    const name = index === 0 ? "レビューの本文" : `${index} 件目の指摘`;
    if (text.trim() === "" || text.length > POST_BODY_LENGTH) {
      throw reject(`${name}が空か、${POST_BODY_LENGTH} 文字を超えています`);
    }
    const secret = detectSecretContent(text);
    if (secret) throw reject(`${name}に${secret}らしい文字列があります。取り除いてください`, "secret");
  }
  return parsed.data;
}

/** 行の途中では切らない。切ると、登録済みの秘密値の一部が伏せられずに残る */
function excerptOf(lines: readonly string[]): string {
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    size += line.length + 1;
    if (size > EXCERPT_LENGTH) return [...kept, `…（残り ${lines.length - kept.length} 行は省略）`].join("\n");
    kept.push(line);
  }
  return kept.join("\n");
}

/** 指摘の位置を差分で確かめる。GitHub は、差分にない行が 1 件でもあるとレビュー全体を断る */
function locate(input: Input, index: number, files: ReadonlyMap<string, ChangedFile>): Located {
  const { path, side, line, body } = input;
  const startLine = input.startLine === undefined || input.startLine === line ? null : input.startLine;
  const fail = (reason: string) => reject(`${index + 1} 件目の指摘（${path}）: ${reason}`, "outside_diff");
  const file = files.get(path);
  if (!file) throw fail("この PR の変更ファイルにありません。パスは github_read の表示どおりに指定してください");
  if (file.patch === undefined) {
    throw fail("差分の本文がない（バイナリか、大きすぎるか、内容の変更がない）ため、行を指定できません");
  }
  if (startLine !== null && startLine > line) throw fail("startLine は line より前の行にしてください");
  const sideName = side === "LEFT" ? "変更前" : "変更後";
  const numbered = patchLines(file.patch).flatMap(({ text, hunk, old, new: next }) => {
    const number = side === "LEFT" ? old : next;
    return number === null ? [] : [{ text, hunk, number }];
  });
  const last = numbered.find(({ number }) => number === line);
  const first = startLine === null ? last : numbered.find(({ number }) => number === startLine);
  if (!first || !last) {
    const missing = last ? startLine : line;
    throw fail(`${sideName}の ${missing} 行は差分にありません。差分に出ている行を指定してください`);
  }
  if (first.hunk !== last.hunk) throw fail("離れた変更（別の @@）にまたがる範囲は指定できません");
  const target = numbered.filter(({ number }) => number >= first.number && number <= line);
  return { path, side, line, startLine, excerpt: excerptOf(target.map(({ text }) => text)), body };
}

const isSettled = ({ status }: GithubReviewPost) => status === "posted" || status === "not_posted";
const sameReview = (
  post: GithubReviewPost,
  other: { body?: string | null | undefined; commitOid: string | null | undefined },
) => other.commitOid === post.commitOid && normalizedText(other.body ?? "") === normalizedText(post.body);

const openReviewed = (app: GithubApp, post: GithubReviewPost) =>
  openRecorded(post, (repository) => openPullRequest(app, { ...repository, number: post.pullRequest.number }));

export interface GithubReviewsOptions {
  dir: string;
  app: GithubApp;
  now?: () => number;
  lookupDelayMs?: number;
}

export type GithubReviews = Awaited<ReturnType<typeof createGithubReviews>>;

export async function createGithubReviews(options: GithubReviewsOptions) {
  const { app } = options;
  const now = options.now ?? Date.now;
  const posts = await createPostRecords<GithubReviewPost>({
    dir: options.dir,
    schema: GithubReviewPostSchema,
    now,
    isPrepared: ({ status }) => status === "waiting",
    isSettled,
    interrupted: (post) => (post.status === "posting" ? { ...post, status: "needs_check", error: UNCONFIRMED } : post),
    start: (post) => ({ ...post, status: "posting", startedAt: new Date(now()).toISOString() }),
    publish: (post) => publish(post),
    reconcile: (post) => reconcile(post),
  });
  const { save } = posts;

  /** 同じコミットに付いた、本文の同じ自分のレビュー */
  const findPosted = async (
    pull: Awaited<ReturnType<typeof openPullRequest>>,
    post: GithubReviewPost,
    signal?: AbortSignal,
  ) => {
    const path = `/pulls/${post.pullRequest.number}/reviews`;
    const reviews = await readOwnPosts(app, pull, path, ListedSchema, signal);
    return reviews.find(({ body, commit_id }) => sameReview(post, { body, commitOid: commit_id }));
  };

  /** 投稿できない理由。`findPosted` で見分けられるよう、同じコミットに同じ本文のレビューは 1 つに限る */
  const blockOf = async (
    pull: Awaited<ReturnType<typeof openPullRequest>>,
    post: GithubReviewPost,
    signal?: AbortSignal,
  ) => {
    if (pull.summary.headOid !== post.commitOid) {
      return (
        `PR の先頭が、レビューしたコミットから変わっています（今の先頭: ${pull.summary.headOid}）。` +
        "github_read で差分を読み直し、指摘を見直してください"
      );
    }
    const found = await findPosted(pull, post, signal);
    if (found) {
      return `同じコミットに、本文の同じレビューをすでに投稿しています（${found.html_url}）。別のレビューなら本文を変えてください`;
    }
    const unclear = posts.othersOf(post).some((other) => other.status === "needs_check" && sameReview(post, other));
    return unclear
      ? "本文の同じ前のレビューが、投稿できたかを確認できていません。先に GitHub で確かめてください"
      : undefined;
  };

  const publish = async (started: GithubReviewPost): Promise<GithubReviewPost> => {
    const notPosted = (error: string) => save({ ...started, status: "not_posted", error });
    let token: string;
    try {
      await app.requireRepository(started.repository);
      const pull = await openReviewed(app, started);
      const blocked = await blockOf(pull, started);
      if (blocked) return await notPosted(blocked);
      token = await app.repositoryToken(started.repository.id, { pull_requests: "write" });
    } catch (error) {
      return notPosted(publicMessage(error));
    }
    const post = await save({ ...started, startedAt: new Date(now()).toISOString() });
    const { owner, repo } = post.repository;
    try {
      const path = `/repos/${owner}/${repo}/pulls/${post.pullRequest.number}/reviews`;
      const created = await app.request("レビューの投稿", path, token, {
        method: "POST",
        json: {
          commit_id: post.commitOid,
          event: "COMMENT",
          body: post.body,
          comments: post.comments.map((item) => ({
            path: item.path,
            body: item.body,
            side: item.side,
            line: item.line,
            ...(item.startLine === null ? {} : { start_line: item.startLine, start_side: item.side }),
          })),
        },
      });
      return await save({ ...post, status: "posted", url: CreatedSchema.parse(created).html_url });
    } catch (error) {
      if (error instanceof GithubRefusal) return save({ ...post, status: "not_posted", error: publicMessage(error) });
    }
    for (let attempt = 0; attempt < LOOKUP_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(options.lookupDelayMs ?? LOOKUP_DELAY_MS);
      const found = await openReviewed(app, post)
        .then((pull) => findPosted(pull, post))
        .catch(() => undefined);
      if (found) return save({ ...post, status: "posted", url: found.html_url });
    }
    return save({ ...post, status: "needs_check", error: UNCONFIRMED });
  };

  const reconcile = async (post: GithubReviewPost): Promise<GithubReviewPost> => {
    const found = await findPosted(await openReviewed(app, post), post);
    if (found) return save({ ...post, status: "posted", url: found.html_url, error: null });
    if (canStillArrive(post.startedAt ?? post.updatedAt, now())) return post;
    return save({ ...post, status: "not_posted", error: NOT_FOUND });
  };

  return {
    get: posts.get,
    check: posts.check,
    discard: posts.discard,
    execute: posts.execute,
    sweep: posts.sweep,
    recover: posts.recover,

    /** 先頭のコミットと指摘の位置を確かめ、内容を固定する。GitHub へは何も書き込まない */
    async prepare(value: unknown, signal?: AbortSignal): Promise<GithubReviewPost> {
      const { owner, repo, number, commitOid, body, comments } = parseBody(value);
      const pull = await openPullRequest(app, { owner, repo, number, signal });
      const { url, title } = pull.summary;
      const draft: GithubReviewPost = {
        id: randomUUID(),
        repository: { id: pull.repository.id, owner: pull.repository.owner, repo: pull.repository.repo },
        pullRequest: { number, url, title },
        commitOid,
        body,
        comments: [],
        status: "waiting",
        url: null,
        error: null,
        startedAt: null,
        ...posts.times(),
      };
      const blocked = await blockOf(pull, draft, signal);
      if (blocked) throw reject(blocked, "blocked");
      // 読む間に PR が進むと、別のコミットの差分で位置を確かめてしまう
      const files = await pull.confirm(
        await pull.readAll("変更ファイルの取得", `/pulls/${number}/files`, PullRequestFileSchema),
      );
      const byPath = new Map(files.map((file) => [file.filename, file]));
      return posts.hold({ ...draft, comments: comments.map((item, index) => locate(item, index, byPath)) });
    },
  };
}
