/**
 * 公開する候補の作成と保管。候補ごとに bare リポジトリを分け、base のキャッシュを alternates で参照する。
 * 候補はメモリにだけ記録するため、起動時に作業ディレクトリを空にする。
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { httpError } from "../errors";
import { createGithubClient, type GithubClient, type GithubRepository } from "../github-repository";
import { SerialLock } from "../serial-lock";
import { githubRepositoryUrl, isGithubName } from "../skill-source";
import { readBundleHeader } from "./bundle";
import { gitFailure, type RunGit } from "./git-runner";
import { inspectCommit } from "./inspect";
import {
  GITHUB_RELAY_LIMITS,
  GithubRelayRejection,
  ONE_COMMIT_HINT,
  PUSH_COMMIT_HINT,
  type GithubCandidate,
  type GithubCandidateCreated,
  type GithubRelayLimits,
} from "./protocol";
import type { ResolvedPushTarget } from "./push-target";

/** これを超えたら、参照する候補が無いときに base を取り直す。gc は候補が参照中の履歴を消し得るので使わない */
const MAX_BASE_PACKS = 50;

export interface GithubCandidateStoreOptions {
  workDir: string;
  git: RunGit;
  github?: GithubClient;
  limits?: Partial<GithubRelayLimits>;
  /** リポジトリを使ってよいかの確認。取得と検査の前に呼び、例外で断る */
  authorizeRepository?: (repository: GithubRepository, signal?: AbortSignal) => Promise<void>;
  /** コミットを追加してよい PR かを確かめる。例外で断る */
  resolvePushTarget: (repository: RepositoryRef, number: number, signal?: AbortSignal) => Promise<ResolvedPushTarget>;
  /** テストだけがローカルのリポジトリへ向ける */
  remoteUrl?: (repository: RepositoryRef) => string;
  now?: () => number;
}

export interface CreateCandidateInput {
  owner: string;
  repo: string;
  /** 省略時はリポジトリの既定ブランチ */
  base?: string | undefined;
  /** コミットを追加する、作成済みの PR の番号。`base` は使わない */
  pullRequest?: number | undefined;
  bundle: ReadableStream<Uint8Array> | null;
  signal?: AbortSignal | undefined;
}

type RepositoryRef = GithubCandidate["repository"];

interface StoredCandidate {
  candidate: GithubCandidate;
  dir: string;
  baseDir: string;
  expiresAt: number;
  /** 公開に使っている間は、期限切れでも消さない */
  claimed: boolean;
}

export type GithubCandidateStore = Awaited<ReturnType<typeof createGithubCandidateStore>>;

async function directoryBytes(dir: string): Promise<number> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        stat(join(entry.parentPath, entry.name)).then(
          (stats) => stats.size,
          () => 0,
        ),
      ),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

export async function createGithubCandidateStore(options: GithubCandidateStoreOptions) {
  const { git, authorizeRepository } = options;
  const github = options.github ?? createGithubClient();
  const limits = { ...GITHUB_RELAY_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const remoteUrl = options.remoteUrl ?? ((target) => `${githubRepositoryUrl(target.owner, target.repo)}.git`);
  const basesDir = join(options.workDir, "bases");
  const candidatesDir = join(options.workDir, "candidates");
  for (const dir of [basesDir, candidatesDir]) {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }

  const candidates = new Map<string, StoredCandidate>();
  const lock = new SerialLock();
  let pending = 0;

  const remove = async (id: string): Promise<boolean> => {
    const stored = candidates.get(id);
    if (!stored || stored.claimed) return false;
    candidates.delete(id);
    await rm(stored.dir, { recursive: true, force: true });
    return true;
  };

  const sweep = async (): Promise<void> => {
    const expired = [...candidates].filter(([, stored]) => stored.expiresAt <= now());
    await Promise.all(expired.map(([id]) => remove(id)));
  };

  const receive = async (input: CreateCandidateInput, path: string): Promise<void> => {
    if (!input.bundle) throw new GithubRelayRejection("invalid_bundle", "bundle がありません");
    let size = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.byteLength;
        if (size <= limits.bundleBytes) return callback(null, chunk);
        callback(
          new GithubRelayRejection(
            "too_large",
            `コミットが大きすぎます（bundle は ${Math.floor(limits.bundleBytes / 1024 ** 2)} MiB まで）。PR を分けてください`,
          ),
        );
      },
    });
    await pipeline(
      Readable.fromWeb(input.bundle as Parameters<typeof Readable.fromWeb>[0]),
      limiter,
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
      input.signal ? { signal: input.signal } : {},
    );
  };

  const isBaseInUse = (baseDir: string): boolean => [...candidates.values()].some((item) => item.baseDir === baseDir);

  const initBare = async (repo: string, signal?: AbortSignal): Promise<void> => {
    await mkdir(repo, { recursive: true, mode: 0o700 });
    const result = await git({ repo, args: ["init", "--quiet", "--bare", "--template="], writable: repo, signal });
    if (!result.ok) throw gitFailure("作業用リポジトリの作成", result);
  };

  /** 取り込む分の空きを、候補が参照していない base を消して作る */
  const reserveBaseSpace = async (keep: string, incoming: number): Promise<void> => {
    const bases = await Promise.all(
      (await readdir(basesDir)).map(async (name) => {
        const dir = join(basesDir, name);
        return { dir, bytes: await directoryBytes(dir) };
      }),
    );
    let total = bases.reduce((sum, item) => sum + item.bytes, incoming);
    for (const { dir, bytes } of bases) {
      if (total <= limits.baseCacheBytes) return;
      if (dir === keep || isBaseInUse(dir)) continue;
      await rm(dir, { recursive: true, force: true });
      total -= bytes;
    }
    if (total <= limits.baseCacheBytes) return;
    // 古い履歴が溜まった base だけで上限に近いと、次も必ず失敗する
    if (!isBaseInUse(keep)) await rm(keep, { recursive: true, force: true });
    throw httpError(507, "中継のディスク上限に達しました。候補の期限が切れてから試してください");
  };

  /** 候補が参照中の base を壊したり太らせたりしないよう、`staging` に取得し、空きを確かめてから移す */
  const fetchBase = async (repository: RepositoryRef, base: string, staging: string, signal?: AbortSignal) => {
    const baseDir = join(basesDir, `${repository.id}.git`);
    const basePacks = join(baseDir, "objects", "pack");
    const packs = await readdir(basePacks).catch(() => []);
    if (packs.filter((name) => name.endsWith(".pack")).length > MAX_BASE_PACKS && !isBaseInUse(baseDir)) {
      await rm(baseDir, { recursive: true, force: true });
    }
    await initBare(baseDir, signal);
    await initBare(staging, signal);
    await writeFile(join(staging, "objects", "info", "alternates"), `${join(baseDir, "objects")}\n`);
    const ref = `refs/heads/${base}`;
    const valid = await git({ repo: staging, args: ["check-ref-format", ref], signal });
    const missing = new GithubRelayRejection(
      "base_not_found",
      `取り込み先のブランチが ${repository.owner}/${repository.repo} にありません。実在するブランチを指定してください`,
    );
    if (!valid.ok) throw missing;

    const url = remoteUrl(repository);
    const remote = { repo: staging, network: true, signal, timeoutMs: limits.baseFetchMs };
    const listed = await git({ ...remote, args: ["ls-remote", "--heads", url, ref] });
    if (!listed.ok) throw gitFailure("GitHub のブランチの確認", listed);
    const heads = listed.stdout.toString("utf8").trim().split("\n");
    if (!heads.some((line) => line.split("\t")[1] === ref)) throw missing;

    const fetched = await git({
      ...remote,
      writable: staging,
      // 移せるように、少量でも pack のまま受け取る
      args: [
        "-c",
        "fetch.unpackLimit=1",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        url,
        `${ref}:${ref}`,
      ],
    });
    if (!fetched.ok) throw gitFailure("取り込み先の履歴の取得", fetched);
    const resolved = await git({ repo: staging, args: ["rev-parse", "--verify", `${ref}^{commit}`], signal });
    if (!resolved.ok) throw gitFailure("取り込み先の確認", resolved);
    const baseOid = resolved.stdout.toString("latin1").trim();

    const stagedPacks = join(staging, "objects", "pack");
    await reserveBaseSpace(baseDir, await directoryBytes(stagedPacks));
    // git は `.idx` を見て pack を使い始めるので、最後に移す
    const files = (await readdir(stagedPacks)).sort((a, b) => Number(a.endsWith(".idx")) - Number(b.endsWith(".idx")));
    for (const file of files) await rename(join(stagedPacks, file), join(basePacks, file));
    // 次の取得で手元の履歴として使う。ブランチ名の階層の衝突 (`a` と `a/b`) を避けて別名にする
    const cachedRef = `refs/relay/${createHash("sha256").update(base).digest("hex")}`;
    const cached = await git({ repo: baseDir, args: ["update-ref", cachedRef, baseOid], writable: baseDir, signal });
    if (!cached.ok) throw gitFailure("取り込み先の履歴の保存", cached);
    await rm(staging, { recursive: true, force: true });
    return { baseDir, baseOid };
  };

  /** 受け取ったオブジェクト。`--fix-thin` が base から補ったものは pack の末尾に付くので、位置で除く */
  const listReceivedObjects = async (repo: string, count: number, signal?: AbortSignal): Promise<string[]> => {
    const packDir = join(repo, "objects", "pack");
    const index = (await readdir(packDir)).find((name) => name.endsWith(".idx"));
    if (!index) throw new GithubRelayRejection("invalid_objects", "コミットに必要なオブジェクトが足りません");
    const listed = await git({
      repo,
      args: ["show-index"],
      stdin: await readFile(join(packDir, index)),
      maxOutputBytes: 8 * 1024 * 1024,
      signal,
    });
    if (!listed.ok) throw gitFailure("受け取ったオブジェクトの一覧", listed);
    return listed.stdout
      .toString("latin1")
      .trim()
      .split("\n")
      .map((line) => line.split(" "))
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .slice(0, count)
      .map((entry) => entry[1]!);
  };

  const build = async (
    input: CreateCandidateInput,
    id: string,
    dir: string,
    bundlePath: string,
  ): Promise<GithubCandidateCreated> => {
    const { signal } = input;
    signal?.throwIfAborted();
    await sweep();
    if (candidates.size >= limits.candidates) {
      throw httpError(429, "確認待ちの候補が多すぎます。先に確認するか、期限が切れてから試してください");
    }
    const header = await readBundleHeader(bundlePath);
    if (header.objects > limits.objects) {
      throw new GithubRelayRejection(
        "too_large",
        `変更が大きすぎます（オブジェクトは ${limits.objects} 件まで）。PR を分けてください`,
      );
    }
    const repository = await github.repository(input.owner, input.repo, signal);
    await authorizeRepository?.(repository, signal);
    const push =
      input.pullRequest === undefined
        ? undefined
        : await options.resolvePushTarget(repository, input.pullRequest, signal);
    const base = push?.branch ?? input.base ?? repository.defaultBranch;
    const { baseDir, baseOid } = await fetchBase(repository, base, join(dir, "base.git"), signal);

    // 途中のコミットを見せずに公開しないよう、追加では PR の先頭の直後だけを受け付ける
    if (push && header.parent !== baseOid) {
      throw new GithubRelayRejection(
        "not_one_commit",
        `コミットの親が PR #${push.target.number} の先頭（ブランチ ${base}）ではありません。${PUSH_COMMIT_HINT}`,
      );
    }
    const ancestor = await git({
      repo: baseDir,
      args: ["merge-base", "--is-ancestor", header.parent, baseOid],
      signal,
    });
    if (!ancestor.ok) {
      if (ancestor.timedOut) throw gitFailure("履歴の照合", ancestor);
      throw new GithubRelayRejection("not_one_commit", `コミットの親が ${base} の履歴にありません。${ONE_COMMIT_HINT}`);
    }

    const repo = join(dir, "repo.git");
    await initBare(repo, signal);
    await writeFile(join(repo, "objects", "info", "alternates"), `${join(baseDir, "objects")}\n`);
    const indexed = await git({
      repo,
      args: ["index-pack", "--stdin", "--fix-thin", "--strict"],
      writable: repo,
      stdin: createReadStream(bundlePath, { start: header.packOffset }),
      signal,
    });
    if (!indexed.ok) {
      console.warn(`[u7agent-github-relay] index-pack: ${indexed.stderr.trim().slice(0, 500)}`);
      throw new GithubRelayRejection(
        "invalid_objects",
        "コミットの中身を検証できませんでした。リポジトリを `--filter` なしで clone し直し、変更をコミットし直してください",
      );
    }
    await rm(bundlePath, { force: true });

    const received = await listReceivedObjects(repo, header.objects, signal);
    const { contents, ...inspected } = await inspectCommit({
      git,
      repo,
      baseRepo: baseDir,
      received,
      commit: header.commit,
      parent: header.parent,
      limits,
      signal,
    });
    const kept = await git({
      repo,
      args: ["update-ref", "refs/heads/candidate", header.commit],
      writable: repo,
      signal,
    });
    if (!kept.ok) throw gitFailure("候補の固定", kept);

    const expiresAt = now() + limits.candidateTtlMs;
    const candidate: GithubCandidate = {
      id,
      repository: { id: repository.id, owner: repository.owner, repo: repository.repo },
      base: { name: base, oid: baseOid },
      ...(push ? { target: push.target } : {}),
      ...inspected,
      expiresAt: new Date(expiresAt).toISOString(),
    };
    signal?.throwIfAborted();
    candidates.set(id, { candidate, dir, baseDir, expiresAt, claimed: false });
    return { candidate, contents };
  };

  return {
    sweep,
    remove,
    remoteUrl,

    /** 公開のために取り出す。使い終えたら `release` で消す */
    async claim(id: string): Promise<{ candidate: GithubCandidate; repo: string } | undefined> {
      await sweep();
      const stored = candidates.get(id);
      if (!stored || stored.claimed) return undefined;
      stored.claimed = true;
      return { candidate: stored.candidate, repo: join(stored.dir, "repo.git") };
    },

    async release(id: string): Promise<void> {
      const stored = candidates.get(id);
      if (stored) stored.claimed = false;
      await remove(id);
    },

    /** 検査したときの base が、今の base の履歴に残っているかを確かめる */
    verifyBase({ repository, base }: Pick<GithubCandidate, "repository" | "base">): Promise<void> {
      return lock.run(async () => {
        const dir = join(candidatesDir, randomUUID());
        try {
          await mkdir(dir, { mode: 0o700 });
          const { baseDir, baseOid } = await fetchBase(repository, base.name, join(dir, "base.git"));
          const ancestor = await git({ repo: baseDir, args: ["merge-base", "--is-ancestor", base.oid, baseOid] });
          if (ancestor.timedOut) throw gitFailure("履歴の照合", ancestor);
          if (!ancestor.ok) {
            throw new GithubRelayRejection(
              "base_rewritten",
              `${base.name} の履歴が書き換わっています。最新を取得し、コミットを作り直してください`,
            );
          }
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
    },

    async get(id: string): Promise<GithubCandidate | undefined> {
      await sweep();
      return candidates.get(id)?.candidate;
    },

    async create(input: CreateCandidateInput): Promise<GithubCandidateCreated> {
      if (!isGithubName(input.owner) || !isGithubName(input.repo)) throw httpError(400, "リポジトリの指定が不正です");
      if (pending >= limits.pendingRequests) throw httpError(429, "中継が混み合っています。時間をおいて試してください");
      pending += 1;
      const id = randomUUID();
      const dir = join(candidatesDir, id);
      try {
        await mkdir(dir, { mode: 0o700 });
        const bundlePath = join(dir, "change.bundle");
        await receive(input, bundlePath);
        return await lock.run(() => build(input, id, dir, bundlePath));
      } catch (error) {
        candidates.delete(id);
        await rm(dir, { recursive: true, force: true });
        throw error;
      } finally {
        pending -= 1;
      }
    },
  };
}
