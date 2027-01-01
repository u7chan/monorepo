/**
 * 候補の公開（ブランチの push と PR の作成）と、その記録。書き込む前に段階を保存し、結果が分からなくなったら
 * GitHub の状態と照合する。段階の意味は protocol.ts、復旧の考え方は docs/github-relay.md を正とする。
 */
import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { httpError, messageFor } from "../errors";
import { KeyedSerialLock } from "../serial-lock";
import type { GithubCandidateStore } from "./candidates";
import { GithubRefusal, PUBLISH_PERMISSIONS, type GithubApp, type PullRequest } from "./github-app";
import {
  GithubPublicationSchema,
  GithubPullRequestTextSchema,
  GithubRelayRejection,
  type GithubPublication,
  type GithubPullRequestText,
} from "./protocol";
import { RELAY_BRANCH_PREFIX, resolvePushTarget } from "./push-target";
import { HEAD_MOVED, type GithubRemote } from "./remote";
import { detectSecretContent } from "./secret-content";

const RETENTION_MS = 30 * 24 * 60 * 60_000;
/** 応答を失った push が、GitHub 側で遅れて成立し得る時間 */
const PUSH_SETTLE_MS = 10 * 60_000;
const HEAD_ATTEMPTS = 3;
const HEAD_RETRY_DELAY_MS = 2000;

const NOTHING_PUBLISHED = "公開されたブランチはありません。もう一度公開するには、PR の作成を最初からやり直してください";
const UNCONFIRMED = "ブランチを公開できたかを確認できていません。時間をおいて確認し直してください";
const UNPROVEN =
  "確認した内容と同じコミットのブランチが GitHub にありますが、この操作で作られたと断定できません。GitHub で確かめ、問題なければ PR の作成を続けてください";
const BRANCH_GONE =
  "一度公開したブランチが GitHub に見つかりません。削除された可能性がありますが、コミットの内容はすでに公開されています。GitHub で確かめてください";
const PULL_REQUEST_UNCONFIRMED =
  "ブランチは公開済みですが、PR を作成できたかを確認できていません。確認し直すか、PR の作成をやり直してください（作成済みなら重複しません）";
const RETRY_FAILED = "PR の作成を続けられませんでした。時間をおいてやり直してください";
const BRANCH_ONLY = "ブランチは公開済みですが、PR を作成できていません。PR の作成だけをやり直せます";
const NOTHING_PUSHED = "PR にコミットは追加されていません。もう一度追加するには、最初からやり直してください";
const PUSH_UNCONFIRMED = "PR にコミットを追加できたかを確認できていません。時間をおいて確認し直してください";
const PUSH_HEAD_DIFFERS =
  "PR のブランチの先頭が、確認した内容と違います。コミットが追加されたかを GitHub で確かめてください";

export interface GithubPublicationsOptions {
  dir: string;
  store: GithubCandidateStore;
  app: GithubApp;
  remote: GithubRemote;
  now?: () => number;
  headRetryDelayMs?: number;
}

export type GithubPublications = Awaited<ReturnType<typeof createGithubPublications>>;

/** 利用者へ返してよい文言。想定外の例外の内容は、サーバーのログにだけ残す */
export function publicMessage(error: unknown): string {
  if (typeof (error as { statusCode?: unknown }).statusCode === "number") return messageFor(error);
  console.error(`[u7agent-github-relay] ${messageFor(error)}`);
  return "中継の処理に失敗しました";
}

/** 同じブランチから別の取り込み先への PR もあり得るので、確認した内容と一致するものを優先する */
function pickPullRequest(record: GithubPublication, found: readonly PullRequest[]): PullRequest | undefined {
  return found.find((item) => matches(record, item)) ?? found[0];
}

function matches(record: GithubPublication, found: PullRequest): boolean {
  return found.headOid === record.commitOid && found.base === record.base.name;
}

function isSettled({ stage }: GithubPublication): boolean {
  return stage === "completed" || stage === "failed";
}

/** 処理が途中で終わった記録を、書き込みの成否を決めつけない段階へ移す */
function interrupted(record: GithubPublication): GithubPublication {
  if (record.stage === "pushing") {
    return { ...record, stage: "needs_check", error: record.target ? PUSH_UNCONFIRMED : UNCONFIRMED };
  }
  if (record.stage === "creating_pull_request") {
    return { ...record, stage: "pushed", error: PULL_REQUEST_UNCONFIRMED };
  }
  if (record.stage === "pushed" && record.error === null) return { ...record, error: BRANCH_ONLY };
  return record;
}

function parseText(text: unknown): GithubPullRequestText {
  const parsed = GithubPullRequestTextSchema.safeParse(text);
  if (!parsed.success) {
    throw new GithubRelayRejection(
      "invalid_text",
      "PR の題名は 1 行 256 文字まで、本文は 65,536 文字までで指定してください",
    );
  }
  const secret = detectSecretContent(parsed.data.title) ?? detectSecretContent(parsed.data.body);
  if (secret) {
    throw new GithubRelayRejection("secret", `PR の題名か本文に${secret}らしい文字列があります。取り除いてください`);
  }
  return parsed.data;
}

export async function createGithubPublications(options: GithubPublicationsOptions) {
  const { dir, store, app, remote } = options;
  const now = options.now ?? Date.now;
  const records = new Map<string, GithubPublication>();
  /** 承認待ち。候補と同じくメモリにだけ持つ */
  const prepared = new Map<string, GithubPublication>();
  const locks = new KeyedSerialLock<string>();
  const pathOf = (id: string) => join(dir, `${id}.json`);

  const save = async (record: GithubPublication): Promise<GithubPublication> => {
    const next = { ...record, updatedAt: new Date(now()).toISOString() };
    records.set(next.id, next);
    const temporary = `${pathOf(next.id)}.tmp`;
    const file = await open(temporary, "w", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(next)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, pathOf(next.id));
    // rename は、ディレクトリを同期するまで電源断で失われ得る
    const parent = await open(dir, "r");
    await parent.sync().finally(() => parent.close());
    return next;
  };

  const update = (record: GithubPublication, change: Partial<GithubPublication>) => save({ ...record, ...change });

  const load = async (): Promise<string[]> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const unfinished: string[] = [];
    for (const name of await readdir(dir)) {
      if (name.endsWith(".tmp")) await rm(join(dir, name), { force: true });
      if (!name.endsWith(".json")) continue;
      const text = await readFile(join(dir, name), "utf8");
      let record: GithubPublication;
      try {
        record = GithubPublicationSchema.parse(JSON.parse(text));
      } catch {
        console.error(`[u7agent-github-relay] 公開の記録を読めません: ${name}`);
        continue;
      }
      records.set(record.id, interrupted(record));
      if (!isSettled(record)) unfinished.push(record.id);
    }
    return unfinished;
  };
  const unfinished = await load();

  const sweep = async (): Promise<void> => {
    for (const id of prepared.keys()) if (!(await store.get(id))) prepared.delete(id);
    for (const record of records.values()) {
      if (!isSettled(record) || Date.parse(record.updatedAt) > now() - RETENTION_MS) continue;
      records.delete(record.id);
      await rm(pathOf(record.id), { force: true });
    }
  };

  const find = async (id: string): Promise<GithubPublication> => {
    const record = records.get(id);
    if (record) return record;
    const waiting = prepared.get(id);
    if (waiting && (await store.get(id))) return waiting;
    prepared.delete(id);
    throw httpError(404, "公開の内容がないか、期限が切れています");
  };

  const remoteHead = (record: GithubPublication) => remote.head(store.remoteUrl(record.repository), record.branch);

  const finish = (record: GithubPublication, found: PullRequest): Promise<GithubPublication> => {
    const pullRequest = { number: found.number, url: found.url };
    const published = record.published || found.headOid === record.commitOid;
    if (matches(record, found)) {
      return update(record, { stage: "completed", published, pullRequest, error: null });
    }
    return update(record, {
      stage: "needs_check",
      published,
      pullRequest,
      error: "PR はありますが、コミットか取り込み先が確認した内容と違います。GitHub で確かめてください",
    });
  };

  const branchChanged = (record: GithubPublication) =>
    update(record, {
      stage: "needs_check",
      error: "公開したブランチの内容が、確認した内容と違います。GitHub で確かめてください",
    });

  const branchMissing = (record: GithubPublication) => {
    if (record.published) return update(record, { stage: "needs_check", error: BRANCH_GONE });
    const startedAt = Date.parse(record.pushStartedAt ?? record.updatedAt);
    const settled = startedAt <= now() - PUSH_SETTLE_MS;
    return update(
      record,
      settled ? { stage: "failed", error: NOTHING_PUBLISHED } : { stage: "needs_check", error: UNCONFIRMED },
    );
  };

  /** ブランチを公開した後の処理。何度呼んでも PR は 1 つしかできない */
  const openPullRequest = async (record: GithubPublication): Promise<GithubPublication> => {
    const { repository, base, branch, title, body } = record;
    let token: string;
    try {
      await app.requireRepository(repository);
      await store.verifyBase(record);
      token = await app.repositoryToken(repository.id, PUBLISH_PERMISSIONS);
      const existing = pickPullRequest(record, await app.findPullRequests({ token, repository, branch }));
      if (existing) return await finish(record, existing);
      const head = await remoteHead(record);
      if (head === undefined) return await branchMissing(record);
      if (head !== record.commitOid) return await branchChanged(record);
    } catch (error) {
      // 断定できるのは push の直後だけ。やり直しでは、前回の PR が作成済みかもしれない
      const retry = record.stage === "needs_check" ? RETRY_FAILED : `ブランチは公開済みです。${RETRY_FAILED}`;
      const notice = record.stage === "pushed" && record.error === null ? BRANCH_ONLY : retry;
      return update(record, { error: `${notice}（${publicMessage(error)}）` });
    }

    const writing = await update(record, { stage: "creating_pull_request", published: true, error: null });
    let created: PullRequest | undefined;
    let notice = BRANCH_ONLY;
    try {
      created = await app.createPullRequest({ token, repository, branch, base: base.name, title, body });
    } catch (error) {
      const reason = publicMessage(error);
      const refused = error instanceof GithubRefusal;
      // 応答を失った場合と、すでに PR があると断られた場合 (422) は、作成済みの PR が見つかり得る
      if (!refused || error.githubStatus === 422) {
        const found = await app.findPullRequests({ token, repository, branch }).catch(() => undefined);
        created = pickPullRequest(record, found ?? []);
        if (!refused || !found) notice = PULL_REQUEST_UNCONFIRMED;
      }
      if (!created) return update(writing, { stage: "pushed", error: `${notice}（${reason}）` });
    }
    return finish(writing, created);
  };

  const push = async (record: GithubPublication, repo: string): Promise<GithubPublication> => {
    const { repository, branch, commitOid } = record;
    const url = store.remoteUrl(repository);
    let writing: GithubPublication;
    let token: string;
    try {
      await app.requireRepository(repository);
      await store.verifyBase(record);
      // 先に無いことを確かめておけば、あとで見つけたブランチは自分が作ったと言える
      if ((await remoteHead(record)) !== undefined) throw httpError(409, "同じ名前のブランチがすでにあります");
      token = await app.repositoryToken(repository.id, PUBLISH_PERMISSIONS);
      writing = await update(record, { stage: "pushing", pushStartedAt: new Date(now()).toISOString() });
    } catch (error) {
      return update(record, { stage: "failed", error: publicMessage(error) });
    }

    const outcome = await remote.push({ url, repo, oid: commitOid, branch, token });
    if (outcome.state === "rejected") return update(writing, { stage: "failed", error: outcome.reason });
    if (outcome.state === "created") return update(writing, { stage: "pushed", published: true });
    for (let attempt = 0; attempt < HEAD_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(options.headRetryDelayMs ?? HEAD_RETRY_DELAY_MS);
      const head = await remoteHead(writing).catch(() => undefined);
      if (head === commitOid) return update(writing, { stage: "needs_check", published: true, error: UNPROVEN });
      if (head !== undefined) return branchChanged(writing);
    }
    return save(interrupted(writing));
  };

  /** PR のブランチの先頭から、追加できたかを決める。自分の PR なので、同じコミットなら誰の push でも完了とする */
  const settlePush = async (record: GithubPublication): Promise<GithubPublication> => {
    const head = await remoteHead(record);
    if (head === record.commitOid) return update(record, { stage: "completed", published: true, error: null });
    if (head !== record.base.oid) return update(record, { stage: "needs_check", error: PUSH_HEAD_DIFFERS });
    const settled = Date.parse(record.pushStartedAt ?? record.updatedAt) <= now() - PUSH_SETTLE_MS;
    return update(
      record,
      settled ? { stage: "failed", error: NOTHING_PUSHED } : { stage: "needs_check", error: PUSH_UNCONFIRMED },
    );
  };

  /** 作成済みの PR のブランチへ、確認したコミットを追加する */
  const pushToPullRequest = async (
    record: GithubPublication,
    number: number,
    repo: string,
  ): Promise<GithubPublication> => {
    const { repository, branch, commitOid, base } = record;
    let writing: GithubPublication;
    let token: string;
    try {
      await app.requireRepository(repository);
      const current = await resolvePushTarget(app, repository, number);
      if (current.branch !== branch || (await remoteHead(record)) !== base.oid) throw httpError(409, HEAD_MOVED);
      token = await app.repositoryToken(repository.id, { contents: "write" });
      writing = await update(record, { stage: "pushing", pushStartedAt: new Date(now()).toISOString() });
    } catch (error) {
      return update(record, { stage: "failed", error: publicMessage(error) });
    }

    const url = store.remoteUrl(repository);
    const outcome = await remote.push({ url, repo, oid: commitOid, branch, token, expectedHead: base.oid });
    if (outcome.state === "rejected") return update(writing, { stage: "failed", error: outcome.reason });
    if (outcome.state === "updated") return update(writing, { stage: "completed", published: true });
    return settlePush(writing).catch(() => save(interrupted(writing)));
  };

  /** 途中で想定外の失敗をしても、処理中のまま残さない */
  const settle = async (id: string, task: () => Promise<GithubPublication>): Promise<GithubPublication> => {
    try {
      return await task();
    } catch (error) {
      const record = records.get(id);
      if (record) {
        records.set(id, interrupted(record));
        await save(interrupted(record)).catch(() => {});
      }
      throw error;
    }
  };

  const reconcile = async (record: GithubPublication): Promise<GithubPublication> => {
    if (record.target) return settlePush(record);
    const { repository, branch } = record;
    const token = await app.repositoryToken(repository.id, { pull_requests: "read" });
    const existing = pickPullRequest(record, await app.findPullRequests({ token, repository, branch }));
    if (existing) return finish(record, existing);
    const head = await remoteHead(record);
    if (head === record.commitOid) {
      return update(record, { published: true, error: record.stage === "pushed" ? BRANCH_ONLY : UNPROVEN });
    }
    if (head !== undefined) return branchChanged(record);
    return branchMissing(record);
  };

  const check = (id: string): Promise<GithubPublication> =>
    locks.run(id, async () => {
      const record = await find(id);
      if (isSettled(record) || record.stage === "prepared") return record;
      return settle(id, () => reconcile(record));
    });

  return {
    sweep,
    check,
    get: find,

    /** 候補に公開の内容を加えて固定する。GitHub へは何も書き込まない */
    async prepare(candidateId: string, text: unknown): Promise<GithubPublication> {
      const candidate = await store.get(candidateId);
      if (!candidate) throw httpError(404, "候補がないか、期限が切れています");
      const { target } = candidate;
      // 追加では PR の題名と本文を変えないので、今の題名を表示にだけ使う
      const { title, body } = target ? { title: target.title, body: "" } : parseText(text);
      if (prepared.has(candidateId) || records.has(candidateId)) {
        throw httpError(409, "この候補の公開の内容は、すでに固定されています");
      }
      const record: GithubPublication = {
        id: candidate.id,
        stage: "prepared",
        repository: candidate.repository,
        base: candidate.base,
        commitOid: candidate.commit.oid,
        ...(target ? { target } : {}),
        branch: target ? candidate.base.name : `${RELAY_BRANCH_PREFIX}${randomBytes(8).toString("hex")}`,
        title,
        body,
        pullRequest: target ? { number: target.number, url: target.url } : null,
        error: null,
        published: false,
        pushStartedAt: null,
        updatedAt: new Date(now()).toISOString(),
      };
      prepared.set(record.id, record);
      return record;
    },

    /** 承認された内容を公開する。2 回目以降は、書き込まずに記録を返す */
    execute(id: string): Promise<GithubPublication> {
      return locks.run(id, async () => {
        const record = await find(id);
        if (record.stage !== "prepared") return record;
        const claimed = await store.claim(id);
        if (!claimed) throw httpError(404, "公開の内容がないか、期限が切れています");
        prepared.delete(id);
        records.set(id, record);
        try {
          return await settle(id, async () => {
            if (record.target) return pushToPullRequest(record, record.target.number, claimed.repo);
            const pushed = await push(record, claimed.repo);
            return pushed.stage === "pushed" ? await openPullRequest(pushed) : pushed;
          });
        } finally {
          await store.release(id);
        }
      });
    },

    /** ブランチだけが公開された状態から PR の作成をやり直す。要確認からは、利用者が確かめた後にだけ呼ぶ */
    createPullRequest(id: string): Promise<GithubPublication> {
      return locks.run(id, async () => {
        const record = await find(id);
        if (record.stage === "completed") return record;
        if (record.target || (record.stage !== "pushed" && record.stage !== "needs_check"))
          throw httpError(409, "PR の作成だけをやり直せる状態ではありません");
        return settle(id, () => openPullRequest(record));
      });
    },

    /** 終わっていない公開を照合する。GitHub へは書き込まない */
    async recover(): Promise<void> {
      for (const id of unfinished.splice(0)) {
        await check(id).catch((error: unknown) => {
          // 次に App を受け取ったときに、もう一度照合する
          unfinished.push(id);
          console.warn(`[u7agent-github-relay] 公開の照合に失敗しました (${id}): ${messageFor(error)}`);
        });
      }
    },
  };
}
