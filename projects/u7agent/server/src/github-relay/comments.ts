/**
 * PR と Issue へのコメントと、PR の指摘への返信の投稿と、その記録。同じ宛先に同じ文章を 2 回投稿しないことを前提に、応答を失った
 * 投稿を文章で照合する。考え方は docs/github-relay.md#コメントの投稿 を正とする。
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { httpError } from "../errors";
import { GithubRefusal, type GithubApp } from "./github-app";
import {
  GITHUB_COMMENT_LIMITS,
  GithubCommentPostBodySchema,
  GithubCommentPostSchema,
  GithubRelayRejection,
  type GithubCommentPost,
} from "./protocol";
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
import { publicMessage } from "./publications";
import { openIssue, openPullRequest, type GithubReadTarget, type OpenRepository } from "./reader";
import { detectSecretContent } from "./secret-content";

const EXCERPT_LENGTH = 400;
/** GitHub が、続けて書き込むときに空けるよう求めている間隔 */
const POST_INTERVAL_MS = 1000;

const SKIPPED = "前の投稿で止まったため、投稿していません";

type Item = GithubCommentPost["items"][number];
type PostedComment = { replyTo: string | null; body: string; url: string };

const UserSchema = z.object({ login: z.string(), type: z.string() }).nullable();
const CreatedSchema = z.object({ html_url: z.string().startsWith("https://github.com/") });
const ListedSchema = z.object({
  user: UserSchema,
  body: z.string().nullish(),
  html_url: z.string(),
  in_reply_to_id: z.number().int().optional(),
});
const ReviewCommentSchema = z.object({
  id: z.number().int(),
  html_url: z.string().startsWith("https://github.com/"),
  pull_request_url: z.string(),
  in_reply_to_id: z.number().int().optional(),
  user: UserSchema,
  path: z.string(),
  line: z.number().int().nullish(),
  original_line: z.number().int().nullish(),
  body: z.string(),
});

type Destination = OpenRepository & { summary: { number: number; url: string; title: string } };

const openDestination = (
  app: GithubApp,
  { issue, ...target }: GithubReadTarget & { issue?: true | undefined },
): Promise<Destination> => (issue ? openIssue(app, target) : openPullRequest(app, target));

const openPosted = (app: GithubApp, post: GithubCommentPost) =>
  openRecorded(post, (repository) => {
    const { number, issue } = post.pullRequest;
    return openDestination(app, { ...repository, number, issue });
  });

const sameComment = (item: Item, other: { replyTo: string | null; body: string }) =>
  (item.replyTo?.id ?? null) === other.replyTo && normalizedText(item.body) === normalizedText(other.body);

const isSettled = ({ stage, items }: GithubCommentPost) =>
  stage === "finished" && items.every(({ status }) => status !== "needs_check");

/** 途中で終わった記録。始めていないものは投稿されず、始めたものは成否を決めつけない */
function interrupted(post: GithubCommentPost): GithubCommentPost {
  if (post.stage !== "posting") return post;
  const items = post.items.map((item): Item => {
    if (item.status === "waiting") return { ...item, status: "not_posted", error: SKIPPED };
    return item.status === "posting" ? { ...item, status: "needs_check", error: UNCONFIRMED } : item;
  });
  return { ...post, stage: "finished", items };
}

function excerptOf(body: string): string {
  const characters = [...body.trim()];
  return characters.length > EXCERPT_LENGTH ? `${characters.slice(0, EXCERPT_LENGTH).join("")}…` : characters.join("");
}

function parseBody(value: unknown) {
  const parsed = GithubCommentPostBodySchema.safeParse(value);
  if (!parsed.success) {
    throw new GithubRelayRejection(
      "invalid_comment",
      "リポジトリ、PR か Issue の番号、返信先の ID のどれかの指定が不正です",
    );
  }
  const { comments, issue } = parsed.data;
  if (issue && comments.some(({ replyTo }) => replyTo !== undefined)) {
    throw new GithubRelayRejection(
      "invalid_comment",
      "Issue のコメントには返信先を付けられません。replyTo を省いてください",
    );
  }
  const total = comments.reduce((sum, { body }) => sum + body.length, 0);
  const { comments: count, totalLength } = GITHUB_COMMENT_LIMITS;
  if (comments.length === 0 || comments.length > count || total > totalLength) {
    throw new GithubRelayRejection("invalid_comment", `コメントは 1〜${count} 件、合計 ${totalLength} 文字までです`);
  }
  for (const [index, { body }] of comments.entries()) {
    if (body.trim() === "" || body.length > POST_BODY_LENGTH) {
      throw new GithubRelayRejection(
        "invalid_comment",
        `${index + 1} 件目の本文が空か、${POST_BODY_LENGTH} 文字を超えています`,
      );
    }
    const secret = detectSecretContent(body);
    if (secret) {
      throw new GithubRelayRejection(
        "secret",
        `${index + 1} 件目に${secret}らしい文字列があります。取り除いてください`,
      );
    }
  }
  return parsed.data;
}

export interface GithubCommentsOptions {
  dir: string;
  app: GithubApp;
  now?: () => number;
  lookupDelayMs?: number;
  postIntervalMs?: number;
}

export type GithubComments = Awaited<ReturnType<typeof createGithubComments>>;

export async function createGithubComments(options: GithubCommentsOptions) {
  const { app } = options;
  const now = options.now ?? Date.now;
  const posts = await createPostRecords<GithubCommentPost>({
    dir: options.dir,
    schema: GithubCommentPostSchema,
    now,
    isPrepared: ({ stage }) => stage === "prepared",
    isSettled,
    interrupted,
    start: (post) => ({ ...post, stage: "posting" }),
    publish: (post) => postAll(post),
    reconcile: (post) => reconcile(post),
  });
  const { save } = posts;
  const change = (post: GithubCommentPost, index: number, next: Partial<Item>): Promise<GithubCommentPost> =>
    save({ ...post, items: post.items.map((item, at) => (at === index ? { ...item, ...next } : item)) });

  /** 宛先に付いている、この App のコメント。`items` の照合に要る種類だけを読む */
  const ownComments = async (
    pull: Destination,
    items: readonly Item[],
    signal?: AbortSignal,
  ): Promise<PostedComment[]> => {
    const { number } = pull.summary;
    const read = (path: string) => readOwnPosts(app, pull, path, ListedSchema, signal);
    const [general, inline] = await Promise.all([
      items.some(({ replyTo }) => replyTo === null) ? read(`/issues/${number}/comments`) : [],
      items.some(({ replyTo }) => replyTo !== null) ? read(`/pulls/${number}/comments`) : [],
    ]);
    return [
      ...general.map(({ body, html_url }) => ({ replyTo: null, body: body ?? "", url: html_url })),
      ...inline.flatMap(({ body, html_url, in_reply_to_id }) =>
        in_reply_to_id === undefined ? [] : [{ replyTo: String(in_reply_to_id), body: body ?? "", url: html_url }],
      ),
    ];
  };

  /** 投稿すると重複する理由。無ければ undefined */
  const duplicateOf = (post: GithubCommentPost, index: number, existing: readonly PostedComment[]) => {
    const item = post.items[index]!;
    const found = existing.find((other) => sameComment(item, other));
    if (found) return `同じ宛先に、同じ文章をすでに投稿しています（${found.url}）`;
    const unclear = posts
      .othersOf(post)
      .some(({ items }) =>
        items.some(
          ({ status, body, replyTo }) =>
            status === "needs_check" && sameComment(item, { body, replyTo: replyTo?.id ?? null }),
        ),
      );
    return unclear
      ? "同じ文章の前の投稿が、投稿できたかを確認できていません。先に GitHub で確かめてください"
      : undefined;
  };

  const lookup = async (post: GithubCommentPost, item: Item): Promise<PostedComment | undefined> =>
    (await ownComments(await openPosted(app, post), [item])).find((other) => sameComment(item, other));

  /** 1 件を投稿する。`halt` なら、残りも失敗するか状況が分からないので続けない */
  const postItem = async (post: GithubCommentPost, index: number, token: string) => {
    const { body, replyTo } = post.items[index]!;
    const { owner, repo } = post.repository;
    const { number } = post.pullRequest;
    const writing = await change(post, index, { status: "posting", startedAt: new Date(now()).toISOString() });
    const path = replyTo ? `pulls/${number}/comments/${replyTo.id}/replies` : `issues/${number}/comments`;
    try {
      const created = await app.request("コメントの投稿", `/repos/${owner}/${repo}/${path}`, token, {
        method: "POST",
        json: { body },
      });
      const { html_url: url } = CreatedSchema.parse(created);
      return { post: await change(writing, index, { status: "posted", url }), halt: false };
    } catch (error) {
      if (error instanceof GithubRefusal) {
        const gone = replyTo !== null && error.githubStatus === 404;
        const reason = gone ? "返信先のコメントが GitHub に見つかりません" : publicMessage(error);
        return { post: await change(writing, index, { status: "not_posted", error: reason }), halt: !gone };
      }
    }
    for (let attempt = 0; attempt < LOOKUP_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(options.lookupDelayMs ?? LOOKUP_DELAY_MS);
      const found = await lookup(writing, writing.items[index]!).catch(() => undefined);
      if (found) return { post: await change(writing, index, { status: "posted", url: found.url }), halt: false };
    }
    return { post: await change(writing, index, { status: "needs_check", error: UNCONFIRMED }), halt: true };
  };

  const postAll = async (started: GithubCommentPost): Promise<GithubCommentPost> => {
    let post = await save(started);
    let token: string;
    let existing: PostedComment[];
    try {
      await app.requireRepository(post.repository);
      existing = await ownComments(await openPosted(app, post), post.items);
      token = await app.repositoryToken(
        post.repository.id,
        post.pullRequest.issue ? { issues: "write" } : { pull_requests: "write" },
      );
    } catch (error) {
      const reason = publicMessage(error);
      return save({
        ...post,
        stage: "finished",
        items: post.items.map((item) => ({ ...item, status: "not_posted", error: reason })),
      });
    }
    let wrote = false;
    for (const index of post.items.keys()) {
      const duplicate = duplicateOf(post, index, existing);
      if (duplicate) {
        post = await change(post, index, { status: "not_posted", error: duplicate });
        continue;
      }
      if (wrote) await delay(options.postIntervalMs ?? POST_INTERVAL_MS);
      wrote = true;
      const result = await postItem(post, index, token);
      post = result.post;
      if (result.halt) break;
    }
    return save(interrupted(post));
  };

  const reconcile = async (post: GithubCommentPost): Promise<GithubCommentPost> => {
    const unclear = post.items.filter(({ status }) => status === "needs_check");
    const existing = await ownComments(await openPosted(app, post), unclear);
    const items = post.items.map((item): Item => {
      if (item.status !== "needs_check") return item;
      const found = existing.find((other) => sameComment(item, other));
      if (found) return { ...item, status: "posted", url: found.url, error: null };
      return canStillArrive(item.startedAt ?? post.updatedAt, now())
        ? item
        : { ...item, status: "not_posted", error: NOT_FOUND };
    });
    return save({ ...post, items });
  };

  return {
    get: posts.get,
    check: posts.check,
    discard: posts.discard,
    execute: posts.execute,
    sweep: posts.sweep,
    recover: posts.recover,

    /** 宛先と返信先を GitHub で確かめ、投稿する内容を固定する。GitHub へは何も書き込まない */
    async prepare(value: unknown, signal?: AbortSignal): Promise<GithubCommentPost> {
      const { owner, repo, number, issue, comments } = parseBody(value);
      const pull = await openDestination(app, { owner, repo, number, issue, signal });
      const readTarget = async (id: string) => {
        const notFound =
          `返信先 ${id} は、この PR のインラインコメントにありません。` +
          "全体コメントやレビュー本文への返信は、replyTo を付けずに投稿してください";
        const path = `${pull.root}/pulls/comments/${id}`;
        const found = ReviewCommentSchema.safeParse(
          await app.request("返信先の確認", path, pull.token, { signal, notFound }),
        );
        if (!found.success) throw httpError(502, "GitHub の応答が不正です");
        if (!found.data.pull_request_url.toLowerCase().endsWith(`${pull.root}/pulls/${number}`.toLowerCase())) {
          throw new GithubRelayRejection("foreign_reply", notFound);
        }
        return found.data;
      };
      const items: Item[] = [];
      for (const { replyTo, body } of comments) {
        let target = replyTo === undefined ? undefined : await readTarget(replyTo);
        // 返信への返信は GitHub が受け付けない
        if (target?.in_reply_to_id !== undefined) target = await readTarget(String(target.in_reply_to_id));
        items.push({
          body,
          replyTo: target
            ? {
                id: String(target.id),
                url: target.html_url,
                author: target.user?.login ?? "ghost",
                path: target.path,
                line: target.line ?? target.original_line ?? null,
                excerpt: excerptOf(target.body),
              }
            : null,
          status: "waiting",
          url: null,
          error: null,
          startedAt: null,
        });
      }
      const { url, title } = pull.summary;
      const post: GithubCommentPost = {
        id: randomUUID(),
        stage: "prepared",
        repository: { id: pull.repository.id, owner: pull.repository.owner, repo: pull.repository.repo },
        pullRequest: { number, url, title, ...(issue ? { issue } : {}) },
        items,
        ...posts.times(),
      };
      const existing = await ownComments(pull, items, signal);
      for (const [index, item] of items.entries()) {
        const repeated = items.slice(0, index).some(({ body, replyTo }) => {
          return sameComment(item, { body, replyTo: replyTo?.id ?? null });
        });
        const reason = repeated ? "同じ宛先に、同じ文章が 2 件あります" : duplicateOf(post, index, existing);
        if (reason) throw new GithubRelayRejection("duplicate", `${index + 1} 件目: ${reason}`);
      }
      return posts.hold(post);
    },
  };
}
