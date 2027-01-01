/**
 * PR へのコメントと返信の投稿と、その記録。同じ宛先に同じ文章を 2 回投稿しないことを前提に、応答を失った
 * 投稿を文章で照合する。考え方は docs/github-relay.md#コメントの投稿 を正とする。
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { httpError, messageFor } from "../errors";
import { KeyedSerialLock } from "../serial-lock";
import { GithubRefusal, type GithubApp } from "./github-app";
import {
  GITHUB_COMMENT_LIMITS,
  GithubCommentPostBodySchema,
  GithubCommentPostSchema,
  GithubRelayRejection,
  type GithubCommentPost,
} from "./protocol";
import { publicMessage } from "./publications";
import { openPullRequest, PAGE_SIZE } from "./reader";
import { createRecordFiles } from "./record-files";
import { detectSecretContent } from "./secret-content";

/** GitHub の上限 */
const COMMENT_LENGTH = 65_536;
const EXCERPT_LENGTH = 400;
const PREPARED_TTL_MS = 60 * 60_000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;
/** 応答を失った投稿が、GitHub 側で遅れて成立し得る時間 */
const SETTLE_MS = 10 * 60_000;
const LOOKUP_ATTEMPTS = 3;
const STABLE_READS = 4;
const LOOKUP_DELAY_MS = 2000;
/** GitHub が、続けて書き込むときに空けるよう求めている間隔 */
const POST_INTERVAL_MS = 1000;

const UNCONFIRMED = "投稿できたかを確認できていません。時間をおいて確認し直してください";
const NOT_FOUND = "GitHub に見つかりません。投稿されていないか、投稿の後に削除されています";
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

const normalized = (body: string) => body.replaceAll("\r\n", "\n").trim();

const sameComment = (item: Item, other: { replyTo: string | null; body: string }) =>
  (item.replyTo?.id ?? null) === other.replyTo && normalized(item.body) === normalized(other.body);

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
    throw new GithubRelayRejection("invalid_comment", "リポジトリ、PR の番号、返信先の ID のどれかの指定が不正です");
  }
  const { comments } = parsed.data;
  const total = comments.reduce((sum, { body }) => sum + body.length, 0);
  const { comments: count, totalLength } = GITHUB_COMMENT_LIMITS;
  if (comments.length === 0 || comments.length > count || total > totalLength) {
    throw new GithubRelayRejection("invalid_comment", `コメントは 1〜${count} 件、合計 ${totalLength} 文字までです`);
  }
  for (const [index, { body }] of comments.entries()) {
    if (body.trim() === "" || body.length > COMMENT_LENGTH) {
      throw new GithubRelayRejection(
        "invalid_comment",
        `${index + 1} 件目の本文が空か、${COMMENT_LENGTH} 文字を超えています`,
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
  const files = createRecordFiles(options.dir, GithubCommentPostSchema);
  const records = new Map<string, GithubCommentPost>();
  /** 承認待ち。メモリにだけ持つ */
  const prepared = new Map<string, GithubCommentPost>();
  const locks = new KeyedSerialLock<string>();
  /** 同じ PR への投稿を並べ、直前の重複の確認と投稿の間に別の投稿を挟まない */
  const pullRequestLocks = new KeyedSerialLock<string>();

  const unfinished: string[] = [];
  for (const record of await files.load()) {
    const post = interrupted(record);
    records.set(post.id, post);
    if (!isSettled(post)) unfinished.push(post.id);
  }

  const save = async (post: GithubCommentPost): Promise<GithubCommentPost> => {
    const next = { ...post, updatedAt: new Date(now()).toISOString() };
    records.set(next.id, next);
    await files.save(next);
    return next;
  };
  const change = (post: GithubCommentPost, index: number, next: Partial<Item>): Promise<GithubCommentPost> =>
    save({ ...post, items: post.items.map((item, at) => (at === index ? { ...item, ...next } : item)) });

  const find = (id: string): GithubCommentPost => {
    const record = records.get(id);
    if (record) return record;
    const waiting = prepared.get(id);
    if (waiting && Date.parse(waiting.expiresAt) > now()) return waiting;
    prepared.delete(id);
    throw httpError(404, "投稿の内容がないか、期限が切れています");
  };

  /** PR に付いている、この App のコメント。`items` の照合に要る種類だけを読む */
  const ownComments = async (
    pull: Awaited<ReturnType<typeof openPullRequest>>,
    items: readonly Item[],
    signal?: AbortSignal,
  ): Promise<PostedComment[]> => {
    const bot = `${await app.slug(signal)}[bot]`.toLowerCase();
    const { number } = pull.summary;
    /** 読む間に 1 件消えるとページの境目がずれて別の 1 件が漏れるため、続けて同じ一覧になるまで使わない */
    const read = async (path: string) => {
      const readOnce = () => pull.readAll("投稿済みのコメントの確認", path, ListedSchema);
      let list = await readOnce();
      for (let reads = 1; list.length >= PAGE_SIZE; reads += 1) {
        if (reads >= STABLE_READS) throw httpError(409, "読んでいる間にコメントが変わり続けたため、確認できません");
        const previous = list;
        list = await readOnce();
        const same =
          list.length === previous.length && list.every((item, at) => item.html_url === previous[at]!.html_url);
        if (same) break;
      }
      return list;
    };
    const lists = await Promise.all([
      items.some(({ replyTo }) => replyTo === null) ? read(`/issues/${number}/comments`) : [],
      items.some(({ replyTo }) => replyTo !== null) ? read(`/pulls/${number}/comments`) : [],
    ]);
    const [general, inline] = lists.map((list) =>
      list.filter(({ user }) => user?.type === "Bot" && user.login.toLowerCase() === bot),
    );
    return [
      ...general!.map(({ body, html_url }) => ({ replyTo: null, body: body ?? "", url: html_url })),
      ...inline!.flatMap(({ body, html_url, in_reply_to_id }) =>
        in_reply_to_id === undefined ? [] : [{ replyTo: String(in_reply_to_id), body: body ?? "", url: html_url }],
      ),
    ];
  };

  /** 投稿すると重複する理由。無ければ undefined */
  const duplicateOf = (post: GithubCommentPost, index: number, existing: readonly PostedComment[]) => {
    const item = post.items[index]!;
    const found = existing.find((other) => sameComment(item, other));
    if (found) return `同じ宛先に、同じ文章をすでに投稿しています（${found.url}）`;
    const unclear = [...records.values()].some(
      (other) =>
        other.id !== post.id &&
        other.repository.id === post.repository.id &&
        other.pullRequest.number === post.pullRequest.number &&
        other.items.some(
          ({ status, body, replyTo }) =>
            status === "needs_check" && sameComment(item, { body, replyTo: replyTo?.id ?? null }),
        ),
    );
    return unclear
      ? "同じ文章の前の投稿が、投稿できたかを確認できていません。先に GitHub で確かめてください"
      : undefined;
  };

  const openFor = async ({ repository, pullRequest }: GithubCommentPost) => {
    const { owner, repo, id } = repository;
    const pull = await openPullRequest(app, { owner, repo, number: pullRequest.number });
    // 移転の後に、同じ名前で別のリポジトリが作られていることがある
    if (pull.repository.id !== id) {
      throw httpError(409, "リポジトリが移動し、同じ名前の別のリポジトリになっています。GitHub で確かめてください");
    }
    return pull;
  };

  const lookup = async (post: GithubCommentPost, item: Item): Promise<PostedComment | undefined> =>
    (await ownComments(await openFor(post), [item])).find((other) => sameComment(item, other));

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
      existing = await ownComments(await openFor(post), post.items);
      token = await app.repositoryToken(post.repository.id, { pull_requests: "write" });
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
    const existing = await ownComments(await openFor(post), unclear);
    const items = post.items.map((item): Item => {
      if (item.status !== "needs_check") return item;
      const found = existing.find((other) => sameComment(item, other));
      if (found) return { ...item, status: "posted", url: found.url, error: null };
      const settled = Date.parse(item.startedAt ?? post.updatedAt) <= now() - SETTLE_MS;
      return settled ? { ...item, status: "not_posted", error: NOT_FOUND } : item;
    });
    return save({ ...post, items });
  };

  const check = (id: string): Promise<GithubCommentPost> =>
    locks.run(id, async () => {
      const post = find(id);
      return post.stage === "prepared" || isSettled(post) ? post : reconcile(post);
    });

  return {
    check,
    get: find,

    /** 宛先と返信先を GitHub で確かめ、投稿する内容を固定する。GitHub へは何も書き込まない */
    async prepare(value: unknown, signal?: AbortSignal): Promise<GithubCommentPost> {
      const { owner, repo, number, comments } = parseBody(value);
      const pull = await openPullRequest(app, { owner, repo, number, signal });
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
        pullRequest: { number, url, title },
        items,
        expiresAt: new Date(now() + PREPARED_TTL_MS).toISOString(),
        updatedAt: new Date(now()).toISOString(),
      };
      const existing = await ownComments(pull, items, signal);
      for (const [index, item] of items.entries()) {
        const repeated = items.slice(0, index).some(({ body, replyTo }) => {
          return sameComment(item, { body, replyTo: replyTo?.id ?? null });
        });
        const reason = repeated ? "同じ宛先に、同じ文章が 2 件あります" : duplicateOf(post, index, existing);
        if (reason) throw new GithubRelayRejection("duplicate", `${index + 1} 件目: ${reason}`);
      }
      prepared.set(post.id, post);
      return post;
    },

    /** 承認を待つ内容を捨てる。始めた投稿には効かない */
    discard(id: string): void {
      prepared.delete(id);
    },

    /** 承認された内容を投稿する。2 回目以降は、書き込まずに記録を返す */
    execute(id: string): Promise<GithubCommentPost> {
      return locks.run(id, async () => {
        const post = find(id);
        if (post.stage !== "prepared") return post;
        const started: GithubCommentPost = { ...post, stage: "posting" };
        prepared.delete(id);
        records.set(id, started);
        const key = `${post.repository.id}#${post.pullRequest.number}`;
        try {
          return await pullRequestLocks.run(key, () => postAll(started));
        } catch (error) {
          const stopped = interrupted(records.get(id) ?? started);
          records.set(id, stopped);
          await files.save(stopped).catch(() => {});
          throw error;
        }
      });
    },

    async sweep(): Promise<void> {
      for (const [id, { expiresAt }] of prepared) if (Date.parse(expiresAt) <= now()) prepared.delete(id);
      for (const post of records.values()) {
        if (!isSettled(post) || Date.parse(post.updatedAt) > now() - RETENTION_MS) continue;
        records.delete(post.id);
        await files.remove(post.id);
      }
    },

    /** 途中で終わった投稿を照合する。GitHub へは書き込まない */
    async recover(): Promise<void> {
      for (const id of unfinished.splice(0)) {
        await check(id).catch((error: unknown) => {
          // 次に App を受け取ったときに、もう一度照合する
          unfinished.push(id);
          console.warn(`[u7agent-github-relay] 投稿の照合に失敗しました (${id}): ${messageFor(error)}`);
        });
      }
    },
  };
}
