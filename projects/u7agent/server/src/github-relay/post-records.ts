/**
 * 文章の投稿 1 回分の記録。承認待ちはメモリに、始めた投稿はディスクに持ち、1 つの内容を 1 回だけ実行する。
 * 途中で終わった投稿は照合するだけで、書き込みを再開しない (docs/github-relay.md#コメントの投稿)。
 */
import type { z } from "zod";
import { httpError, messageFor } from "../errors";
import { KeyedSerialLock } from "../serial-lock";
import type { GithubApp } from "./github-app";
import { PAGE_SIZE, type OpenRepository } from "./reader";
import { createRecordFiles } from "./record-files";

/** GitHub の上限 */
export const POST_BODY_LENGTH = 65_536;
export const LOOKUP_ATTEMPTS = 3;
export const LOOKUP_DELAY_MS = 2000;
const PREPARED_TTL_MS = 60 * 60_000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;
/** 応答を失った投稿が、GitHub 側で遅れて成立し得る時間 */
const SETTLE_MS = 10 * 60_000;
const STABLE_READS = 4;

export const UNCONFIRMED = "投稿できたかを確認できていません。時間をおいて確認し直してください";
export const NOT_FOUND = "GitHub に見つかりません。投稿されていないか、投稿の後に削除されています";

interface PostRecord {
  id: string;
  repository: { id: number; owner: string; repo: string };
  pullRequest?: { number: number };
  /** 起票では null */
  issue?: { number: number } | null;
  expiresAt: string;
  updatedAt: string;
}

export const normalizedText = (text: string) => text.replaceAll("\r\n", "\n").trim();

export const canStillArrive = (startedAt: string, now: number) => Date.parse(startedAt) > now - SETTLE_MS;

/** 同じ宛先への投稿をまとめる鍵。Issue と PR は番号を分け合うので区別しない */
const destinationOf = ({ repository, pullRequest, issue }: PostRecord) =>
  `${repository.id}#${(pullRequest ?? issue)?.number ?? "new"}`;

export async function openRecorded<T extends OpenRepository>(
  { repository: { owner, repo, id } }: PostRecord,
  open: (repository: { owner: string; repo: string }) => Promise<T>,
): Promise<T> {
  const opened = await open({ owner, repo });
  // 移転の後に、同じ名前で別のリポジトリが作られていることがある
  if (opened.repository.id !== id) {
    throw httpError(409, "リポジトリが移動し、同じ名前の別のリポジトリになっています。GitHub で確かめてください");
  }
  return opened;
}

/** この App が投稿したもの。読む間に 1 件消えるとページの境目がずれて漏れるため、続けて同じ一覧になるまで使わない */
export async function readOwnPosts<T extends { html_url: string; user: { login: string; type: string } | null }>(
  app: GithubApp,
  { readAll }: Pick<OpenRepository, "readAll">,
  path: string,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T[]> {
  const bot = `${await app.slug(signal)}[bot]`.toLowerCase();
  const readOnce = () => readAll("投稿済みのものの確認", path, schema);
  let list = await readOnce();
  for (let reads = 1; list.length >= PAGE_SIZE; reads += 1) {
    if (reads >= STABLE_READS) throw httpError(409, "読んでいる間に一覧が変わり続けたため、確認できません");
    const previous = list;
    list = await readOnce();
    const same = list.length === previous.length && list.every((item, at) => item.html_url === previous[at]!.html_url);
    if (same) break;
  }
  return list.filter(({ user }) => user?.type === "Bot" && user.login.toLowerCase() === bot);
}

export interface PostRecordsOptions<T extends PostRecord> {
  dir: string;
  schema: z.ZodType<T>;
  now: () => number;
  isPrepared: (post: T) => boolean;
  /** これ以上変わらない */
  isSettled: (post: T) => boolean;
  /** 途中で終わった投稿の、成否を決めつけない形 */
  interrupted: (post: T) => T;
  start: (post: T) => T;
  /** 書き込む。段階は `save` で残す */
  publish: (post: T) => Promise<T>;
  /** GitHub と照合する。書き込まない */
  reconcile: (post: T) => Promise<T>;
}

export type PostRecords<T extends PostRecord> = Awaited<ReturnType<typeof createPostRecords<T>>>;

export async function createPostRecords<T extends PostRecord>(options: PostRecordsOptions<T>) {
  const { now, isPrepared, isSettled, interrupted } = options;
  const files = createRecordFiles(options.dir, options.schema);
  const records = new Map<string, T>();
  const prepared = new Map<string, T>();
  const locks = new KeyedSerialLock<string>();
  /** 同じ宛先への投稿を並べ、直前の重複の確認と投稿の間に別の投稿を挟まない */
  const destinationLocks = new KeyedSerialLock<string>();

  const unfinished: string[] = [];
  for (const record of await files.load()) {
    const post = interrupted(record);
    records.set(post.id, post);
    if (!isSettled(post)) unfinished.push(post.id);
  }

  const get = (id: string): T => {
    const record = records.get(id);
    if (record) return record;
    const waiting = prepared.get(id);
    if (waiting && Date.parse(waiting.expiresAt) > now()) return waiting;
    prepared.delete(id);
    throw httpError(404, "投稿の内容がないか、期限が切れています");
  };

  const check = (id: string): Promise<T> =>
    locks.run(id, async () => {
      const post = get(id);
      return isPrepared(post) || isSettled(post) ? post : options.reconcile(post);
    });

  return {
    get,
    check,

    async save(post: T): Promise<T> {
      const next = { ...post, updatedAt: new Date(now()).toISOString() };
      records.set(next.id, next);
      await files.save(next);
      return next;
    },

    /** 同じ宛先へ、これまでに始めた別の投稿 */
    othersOf: (post: T): T[] =>
      [...records.values()].filter((other) => other.id !== post.id && destinationOf(other) === destinationOf(post)),

    times: () => ({
      expiresAt: new Date(now() + PREPARED_TTL_MS).toISOString(),
      updatedAt: new Date(now()).toISOString(),
    }),

    /** 承認を待つ */
    hold(post: T): T {
      prepared.set(post.id, post);
      return post;
    },

    /** 承認を待つ内容を捨てる。始めた投稿には効かない */
    discard(id: string): void {
      prepared.delete(id);
    },

    /** 承認された内容を投稿する。2 回目以降は、書き込まずに記録を返す */
    execute(id: string): Promise<T> {
      return locks.run(id, async () => {
        const post = get(id);
        if (!isPrepared(post)) return post;
        const started = options.start(post);
        prepared.delete(id);
        records.set(id, started);
        try {
          return await destinationLocks.run(destinationOf(post), () => options.publish(started));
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
