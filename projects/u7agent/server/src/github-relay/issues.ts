/**
 * Issue の起票と更新。更新は、読んだときから変わっていないことを承認の前と書き込みの直前に確かめ、他の人の
 * 変更を古い内容で上書きしない。考え方は docs/github-relay.md#issue-の起票と更新 を正とする。
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { httpError } from "../errors";
import { GithubRefusal, type GithubApp } from "./github-app";
import {
  canStillArrive,
  createPostRecords,
  LOOKUP_ATTEMPTS,
  LOOKUP_DELAY_MS,
  normalizedText,
  NOT_FOUND,
  openRecorded,
  readOwnPosts,
  UNCONFIRMED,
} from "./post-records";
import {
  GithubIssuePostBodySchema,
  GithubIssuePostSchema,
  GithubRelayRejection,
  type GithubIssuePost,
  type GithubIssuePostBody,
} from "./protocol";
import { publicMessage } from "./publications";
import {
  issueLabelsOf,
  IssueSchema,
  issueStateOf,
  openIssue,
  openRepository,
  type OpenRepository,
  type RawIssue,
} from "./reader";
import { detectSecretContent } from "./secret-content";

/** GitHub の時計とのずれ */
const CLOCK_SKEW_MS = 5 * 60_000;
const SHOWN_LABELS = 50;

const NOT_APPLIED = "更新は反映されていません";
const DIVERGED = "GitHub の今の内容が、更新前とも更新後とも違います。GitHub で確かめてください";

const LabelSchema = z.object({ name: z.string() });

type Content = { title: string; body: string; labels: string[]; state: ReturnType<typeof issueStateOf> };

const reject = (message: string, code = "invalid_issue") => new GithubRelayRejection(code, message);

const contentOf = (issue: RawIssue): Content => ({
  title: issue.title,
  body: issue.body ?? "",
  labels: issueLabelsOf(issue),
  state: issueStateOf(issue),
});

const labelKey = (labels: readonly string[]) => JSON.stringify(labels.map((label) => label.toLowerCase()).sort());

/** 投稿した内容のうち、GitHub に入っていない項目 */
function missingFrom(current: Content, post: GithubIssuePost): string[] {
  return [
    ...(post.title === null || post.title.trim() === current.title.trim() ? [] : ["題名"]),
    ...(post.body === null || normalizedText(post.body) === normalizedText(current.body) ? [] : ["本文"]),
    ...(post.labels === null || labelKey(post.labels) === labelKey(current.labels) ? [] : ["ラベル"]),
    ...(post.state === null || post.state === current.state ? [] : ["状態"]),
  ];
}

const sameContent = (a: Content, b: Content) =>
  a.title === b.title && a.body === b.body && a.state === b.state && labelKey(a.labels) === labelKey(b.labels);

function parseBody(value: unknown): GithubIssuePostBody {
  const parsed = GithubIssuePostBodySchema.safeParse(value);
  if (!parsed.success) {
    throw reject(
      "リポジトリ、Issue の番号、題名（1〜256 文字で改行なし）、本文（65,536 文字まで）、状態のどれかの指定が不正です",
    );
  }
  for (const [name, text] of [
    ["題名", parsed.data.title],
    ["本文", parsed.data.body],
  ] as const) {
    const secret = text === undefined ? undefined : detectSecretContent(text);
    if (secret) throw reject(`${name}に${secret}らしい文字列があります。取り除いてください`, "secret");
  }
  return parsed.data;
}

/** リポジトリにあるラベルの表記に揃える。無い名前を送ると、GitHub が新しく作ってしまう */
async function existingLabels({ readAll }: OpenRepository, labels: readonly string[]): Promise<string[]> {
  if (labels.length === 0) return [];
  const names = (await readAll("ラベルの取得", "/labels", LabelSchema)).map(({ name }) => name);
  const byKey = new Map(names.map((name) => [name.toLowerCase(), name]));
  const missing = labels.filter((label) => !byKey.has(label.trim().toLowerCase()));
  if (missing.length > 0) {
    const shown = names.slice(0, SHOWN_LABELS).map((name) => JSON.stringify(name));
    const rest = names.length > shown.length ? ` ほか ${names.length - shown.length} 件` : "";
    throw reject(
      `リポジトリにないラベルです: ${missing.map((label) => JSON.stringify(label)).join("、")}。` +
        `新しいラベルは作りません（使えるもの: ${shown.join("、") || "なし"}${rest}）`,
      "unknown_label",
    );
  }
  return [...new Set(labels.map((label) => byKey.get(label.trim().toLowerCase())!))];
}

const isSettled = ({ status }: GithubIssuePost) => status === "posted" || status === "not_posted";

export interface GithubIssuesOptions {
  dir: string;
  app: GithubApp;
  now?: () => number;
  lookupDelayMs?: number;
}

export type GithubIssues = Awaited<ReturnType<typeof createGithubIssues>>;

export async function createGithubIssues(options: GithubIssuesOptions) {
  const { app } = options;
  const now = options.now ?? Date.now;
  const posts = await createPostRecords<GithubIssuePost>({
    dir: options.dir,
    schema: GithubIssuePostSchema,
    now,
    isPrepared: ({ status }) => status === "waiting",
    isSettled,
    interrupted: (post) => (post.status === "posting" ? { ...post, status: "needs_check", error: UNCONFIRMED } : post),
    start: (post) => ({ ...post, status: "posting", startedAt: new Date(now()).toISOString() }),
    publish: (post) => publish(post),
    reconcile: (post) => reconcile(post),
  });
  const { save } = posts;
  const startedAt = (post: GithubIssuePost) => post.startedAt ?? post.updatedAt;

  const openTarget = (post: GithubIssuePost, number: number) =>
    openRecorded(post, (repository) => openIssue(app, { ...repository, number }));
  const openOwner = (post: GithubIssuePost) =>
    openRecorded(post, (repository) => openRepository(app, repository, "issues"));

  /** 書き込むと、重複か、順序の分からない上書きになる理由 */
  const conflictOf = (post: GithubIssuePost): string | undefined => {
    const others = posts.othersOf(post);
    if (post.issue) {
      return others.some((other) => other.status === "needs_check" && canStillArrive(startedAt(other), now()))
        ? "この Issue への前の更新が、反映されたかを確認できていません。時間をおいて GitHub で確かめてください"
        : undefined;
    }
    const same = others.find(
      (other) =>
        (other.status === "posted" || other.status === "needs_check") &&
        other.title === post.title &&
        normalizedText(other.body ?? "") === normalizedText(post.body ?? ""),
    );
    if (!same) return undefined;
    return same.status === "posted"
      ? `題名と本文の同じ Issue をすでに起票しています（${same.url}）。別の Issue なら内容を変えてください`
      : "題名と本文の同じ前の起票が、できたかを確認できていません。先に GitHub で確かめてください";
  };

  /** 応答を失った起票で作られた Issue */
  const findCreated = async (post: GithubIssuePost): Promise<RawIssue | undefined> => {
    const from = Date.parse(startedAt(post)) - CLOCK_SKEW_MS;
    const since = encodeURIComponent(new Date(from).toISOString());
    const path = `/issues?state=all&sort=created&direction=desc&since=${since}`;
    const known = new Set(posts.othersOf(post).map(({ url }) => url));
    return (await readOwnPosts(app, await openOwner(post), path, IssueSchema)).find(
      (issue) =>
        !issue.pull_request &&
        !known.has(issue.html_url) &&
        // `since` は最終更新で絞るので、前からある Issue も混ざる
        Date.parse(issue.created_at) >= from &&
        issue.title.trim() === post.title?.trim() &&
        normalizedText(issue.body ?? "") === normalizedText(post.body ?? ""),
    );
  };

  /** 書き込みの結果。GitHub は、受け付けた要求の一部を黙って無視することがある */
  const posted = (post: GithubIssuePost, issue: RawIssue) => {
    const missing = missingFrom(contentOf(issue), post);
    return save({
      ...post,
      status: "posted",
      url: issue.html_url,
      error: missing.length === 0 ? null : `${missing.join("と")}は、指定したとおりになっていません`,
    });
  };

  /** GitHub と照合する。分からなければ undefined */
  const lookup = async (post: GithubIssuePost): Promise<GithubIssuePost | undefined> => {
    const late = canStillArrive(startedAt(post), now());
    if (!post.issue || !post.before) {
      const found = await findCreated(post);
      if (found) return posted(post, found);
      return late ? undefined : save({ ...post, status: "not_posted", error: NOT_FOUND });
    }
    const { issue } = await openTarget(post, post.issue.number);
    const current = contentOf(issue);
    if (missingFrom(current, post).length === 0) return posted(post, issue);
    if (late) return undefined;
    return sameContent(current, post.before)
      ? save({ ...post, status: "not_posted", error: NOT_APPLIED })
      : save({ ...post, status: "needs_check", error: DIVERGED });
  };

  const requireUnchanged = async (post: GithubIssuePost): Promise<void> => {
    if (!post.issue || !post.before) return;
    const { issue } = await openTarget(post, post.issue.number);
    // 最終更新は秒単位なので、同じ秒の変更を内容でも見分ける
    if (issue.updated_at !== post.before.updatedAt || !sameContent(contentOf(issue), post.before)) {
      throw httpError(409, "承認を待つ間に Issue が更新されました。github_read で読み直し、変更を見直してください");
    }
  };

  const publish = async (started: GithubIssuePost): Promise<GithubIssuePost> => {
    let token: string;
    try {
      await app.requireRepository(started.repository);
      const conflict = conflictOf(started);
      if (conflict) throw httpError(409, conflict);
      if (started.labels !== null) await existingLabels(await openOwner(started), started.labels);
      token = await app.repositoryToken(started.repository.id, { issues: "write" });
      await requireUnchanged(started);
    } catch (error) {
      return save({ ...started, status: "not_posted", error: publicMessage(error) });
    }
    const post = await save({ ...started, startedAt: new Date(now()).toISOString() });
    const { owner, repo } = post.repository;
    const { title, body, labels, state } = post;
    let saved: unknown;
    try {
      saved = await app.request(
        post.issue ? "Issue の更新" : "Issue の起票",
        `/repos/${owner}/${repo}/issues${post.issue ? `/${post.issue.number}` : ""}`,
        token,
        {
          method: post.issue ? "PATCH" : "POST",
          json: {
            ...(title === null ? {} : { title }),
            ...(body === null ? {} : { body }),
            ...(labels === null ? {} : { labels }),
            ...(state === null ? {} : state === "open" ? { state } : { state: "closed", state_reason: state }),
          },
        },
      );
    } catch (error) {
      if (error instanceof GithubRefusal) return save({ ...post, status: "not_posted", error: publicMessage(error) });
    }
    const parsed = IssueSchema.safeParse(saved);
    if (parsed.success) return posted(post, parsed.data);
    for (let attempt = 0; attempt < LOOKUP_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(options.lookupDelayMs ?? LOOKUP_DELAY_MS);
      const found = await lookup(post).catch(() => undefined);
      if (found) return found;
    }
    return save({ ...post, status: "needs_check", error: UNCONFIRMED });
  };

  const reconcile = async (post: GithubIssuePost): Promise<GithubIssuePost> => (await lookup(post)) ?? post;

  return {
    get: posts.get,
    check: posts.check,
    discard: posts.discard,
    execute: posts.execute,
    sweep: posts.sweep,
    recover: posts.recover,

    /** 宛先とラベルを確かめ、書き込む内容を固定する。GitHub へは何も書き込まない */
    async prepare(value: unknown, signal?: AbortSignal): Promise<GithubIssuePost> {
      const input = parseBody(value);
      const { owner, repo } = input;
      const draft = ({ repository }: OpenRepository) => ({
        id: randomUUID(),
        repository: { id: repository.id, owner: repository.owner, repo: repository.repo },
        status: "waiting" as const,
        url: null,
        error: null,
        startedAt: null,
        ...posts.times(),
      });
      let post: GithubIssuePost;
      if (input.action === "create") {
        const opened = await openRepository(app, { owner, repo, signal }, "issues");
        const labels = await existingLabels(opened, input.labels);
        post = {
          ...draft(opened),
          issue: null,
          title: input.title,
          body: input.body,
          labels,
          state: null,
          before: null,
        };
      } else {
        const { number } = input;
        const opened = await openIssue(app, { owner, repo, number, signal });
        const { issue, summary } = opened;
        if (input.readAt !== issue.updated_at) {
          throw reject(
            `Issue #${number} は、読んだときから更新されています（今の最終更新: ${issue.updated_at}）。` +
              "github_read で読み直し、変更を見直してください",
            "stale",
          );
        }
        const before = contentOf(issue);
        const { state } = input;
        if (state !== undefined && state !== "open" && before.state !== "open" && state !== before.state) {
          throw reject("すでに閉じている Issue の、閉じた理由だけを変えることはできません（GitHub が無視します）");
        }
        const wanted: GithubIssuePost = {
          ...draft(opened),
          issue: { number, url: summary.url, title: summary.title, issue: true },
          title: input.title ?? null,
          body: input.body ?? null,
          labels: input.labels ? await existingLabels(opened, input.labels) : null,
          state: state ?? null,
          before: { ...before, updatedAt: issue.updated_at },
        };
        // 同じ内容の項目は送らない。カードに出ない書き込みをしないため
        const changed = new Set(missingFrom(before, wanted));
        if (changed.size === 0) throw reject("今の内容と同じで、変更がありません");
        post = {
          ...wanted,
          title: changed.has("題名") ? wanted.title : null,
          body: changed.has("本文") ? wanted.body : null,
          labels: changed.has("ラベル") ? wanted.labels : null,
          state: changed.has("状態") ? wanted.state : null,
        };
      }
      const conflict = conflictOf(post);
      if (conflict) throw reject(conflict, "duplicate");
      return posts.hold(post);
    },
  };
}
