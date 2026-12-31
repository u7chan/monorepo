/**
 * 取り込んだコミットの検査。確認カードに出す内容と公開される内容が一致することを、ここで保証する。
 */
import { detectDangerousFile } from "../shared-content-detection";
import { gitFailure, type GitResult, type GitRun, type RunGit } from "./git-runner";
import {
  GithubRelayRejection,
  ONE_COMMIT_HINT,
  type GithubCandidate,
  type GithubCandidateFile,
  type GithubRelayLimits,
} from "./protocol";
import { detectSecretContent } from "./secret-content";

const NO_MODE = "000000";
const SUBMODULE_MODE = "160000";
const LFS_POINTER = "version https://git-lfs.github.com/spec/";
const LFS_ATTRIBUTE = /^\s*[^#\s].*\bfilter=lfs\b/;

export interface InspectInput {
  git: RunGit;
  repo: string;
  /** base のキャッシュ */
  baseRepo: string;
  commit: string;
  parent: string;
  /** bundle で受け取った全オブジェクト */
  received: readonly string[];
  limits: GithubRelayLimits;
  signal?: AbortSignal | undefined;
}

export type InspectedCommit = Pick<GithubCandidate, "commit" | "files" | "diff"> & { contents: string[] };

interface RawChange {
  path: string;
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
}

function tooLarge(detail: string): GithubRelayRejection {
  return new GithubRelayRejection("too_large", `変更が大きすぎます（${detail}）。PR を分けてください`);
}

function decodeText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function parsePerson(line: string): GithubCandidate["commit"]["author"] {
  const match = /^(.*?) ?<([^<>]*)> (\d+) ([+-]\d{4})$/.exec(line);
  const date = match ? new Date(Number(match[3]) * 1000) : undefined;
  if (!match || !date || Number.isNaN(date.getTime())) {
    throw new GithubRelayRejection(
      "invalid_commit",
      "コミットの名義か日時の形式が不正です。コミットを作り直してください",
    );
  }
  return { name: match[1]!, email: match[2]!, date: date.toISOString() };
}

function parseCommit(raw: Buffer, input: InspectInput): GithubCandidate["commit"] {
  const text = decodeText(raw);
  const split = text?.indexOf("\n\n") ?? -1;
  if (text === undefined || split === -1) {
    throw new GithubRelayRejection("invalid_commit", "コミットメッセージと名義は UTF-8 で書いてください");
  }
  const headers = text.slice(0, split).split("\n");
  const values = (name: string) =>
    headers.filter((line) => line.startsWith(`${name} `)).map((line) => line.slice(name.length + 1));
  const parents = values("parent");
  if (parents.length !== 1 || parents[0] !== input.parent) {
    throw new GithubRelayRejection("not_one_commit", `コミットの親が 1 つではありません。${ONE_COMMIT_HINT}`);
  }
  const [author, committer] = [values("author"), values("committer")];
  // 署名や独自のヘッダは確認カードに出ないまま公開されるので受け付けない
  if (headers.length !== 4 || values("tree").length !== 1 || author.length !== 1 || committer.length !== 1) {
    throw new GithubRelayRejection(
      "invalid_commit",
      "コミットに署名などの追加情報が付いています。`git commit --amend --no-gpg-sign` で外してください",
    );
  }
  return {
    oid: input.commit,
    parentOid: input.parent,
    message: text.slice(split + 2),
    author: parsePerson(author[0]!),
    committer: parsePerson(committer[0]!),
  };
}

function splitNul(output: Buffer): string[] {
  const text = decodeUtf8Paths(output);
  return text.split("\0").slice(0, -1);
}

function decodeUtf8Paths(output: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output);
  } catch {
    throw new GithubRelayRejection("invalid_path", "UTF-8 で表せないファイル名があります。名前を変えてください");
  }
}

function parseRawChanges(output: Buffer): RawChange[] {
  const parts = splitNul(output);
  const changes: RawChange[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const [oldMode, newMode, oldOid, newOid] = parts[index]!.slice(1).split(" ");
    changes.push({ path: parts[index + 1]!, oldMode: oldMode!, newMode: newMode!, oldOid: oldOid!, newOid: newOid! });
  }
  return changes;
}

export async function inspectCommit(input: InspectInput): Promise<InspectedCommit> {
  const { git, repo, limits, signal, commit: oid, parent } = input;
  const run = async (action: string, args: readonly string[], extra: Partial<GitRun> = {}): Promise<GitResult> => {
    const result = await git({ repo, args, signal, ...extra });
    if (!result.ok && !result.overflow) throw gitFailure(action, result);
    return result;
  };

  const commitObject = await run("コミットの読み取り", ["cat-file", "commit", oid], { maxOutputBytes: 64 * 1024 });
  if (commitObject.overflow) throw tooLarge("コミットメッセージ");
  const commit = parseCommit(commitObject.stdout, input);
  const messageSecret = detectSecretContent(commitObject.stdout.toString("utf8"));
  if (messageSecret) {
    throw new GithubRelayRejection("secret", `コミットメッセージか名義に${messageSecret}らしい文字列があります`);
  }

  const diffTree = (...options: string[]) => ["diff-tree", "-r", "--no-renames", ...options, parent, oid];
  const listed = await run("変更ファイルの一覧", diffTree("--raw", "-z", "--no-abbrev"));
  const changes = parseRawChanges(listed.stdout);
  if (listed.overflow || changes.length > limits.files) throw tooLarge(`変更ファイルは ${limits.files} 件まで`);
  if (changes.length === 0) {
    throw new GithubRelayRejection("empty", "コミットに変更がありません。変更を commit してから呼んでください");
  }
  for (const change of changes) rejectPath(change);

  await checkExpandedSize(input, changes, run);
  const blobs = await readBlobs(input, changes, run);
  checkTextSize(changes, blobs, limits);
  const contents = changes.map((change) => rejectContent(change, blobs)).filter((text) => text !== "");

  // 属性 (.gitattributes) で差分を隠せないよう、すべてテキストとして出す
  const numstat = await run("変更行数の集計", diffTree("--numstat", "-z", "--text", "--no-ext-diff", "--no-textconv"));
  const counts = new Map(
    splitNul(numstat.stdout).map((entry) => {
      const [additions, deletions, ...path] = entry.split("\t");
      return [path.join("\t"), { additions: Number(additions), deletions: Number(deletions) }];
    }),
  );
  const patch = await run(
    "差分の作成",
    diffTree("-p", "--text", "--no-ext-diff", "--no-textconv", "--no-color", "--full-index"),
    { maxOutputBytes: limits.diffBytes },
  );
  if (patch.overflow) throw tooLarge(`差分は ${Math.floor(limits.diffBytes / 1024)} KiB まで`);
  const diff = decodeText(patch.stdout);
  if (diff === undefined) throw gitFailure("差分の作成", patch);

  return {
    commit,
    files: changes.map((change) => ({
      path: change.path,
      status: statusOf(change),
      oldMode: change.oldMode,
      newMode: change.newMode,
      ...(counts.get(change.path) ?? { additions: 0, deletions: 0 }),
    })),
    diff,
    contents,
  };
}

function statusOf(change: RawChange): GithubCandidateFile["status"] {
  if (change.oldMode === NO_MODE) return "added";
  return change.newMode === NO_MODE ? "deleted" : "modified";
}

function rejectPath(change: RawChange): void {
  const { path } = change;
  // 以降の理由はパスを含むので、先に確かめる
  if (detectSecretContent(path)) throw new GithubRelayRejection("secret", "ファイル名に秘密情報らしい文字列があります");
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (change.oldMode === SUBMODULE_MODE || change.newMode === SUBMODULE_MODE || name === ".gitmodules") {
    throw new GithubRelayRejection("submodule", `submodule の変更は扱えません: ${path}`);
  }
  if (change.newMode !== NO_MODE && detectDangerousFile(path)) {
    throw new GithubRelayRejection(
      "secret",
      `秘密情報を入れるためのファイルは公開できません。コミットから外してください: ${path}`,
    );
  }
}

type RunNamed = (action: string, args: readonly string[], extra?: Partial<GitRun>) => Promise<GitResult>;

function blobOids(changes: readonly RawChange[]): string[] {
  const oids = changes.flatMap((change) => [
    ...(change.oldMode === NO_MODE ? [] : [change.oldOid]),
    ...(change.newMode === NO_MODE ? [] : [change.newOid]),
  ]);
  return [...new Set(oids)];
}

/** git は base にあるオブジェクトを余分に入れることがある。base にもないものは、確認されないまま残るので断る */
async function rejectUnneeded(input: InspectInput, needed: ReadonlySet<string>, run: RunNamed): Promise<void> {
  const extra = input.received.filter((oid) => !needed.has(oid));
  if (extra.length === 0) return;
  const known = await run("余分なオブジェクトの確認", ["cat-file", "--batch-check=%(objectname)"], {
    repo: input.baseRepo,
    stdin: Buffer.from(`${extra.join("\n")}\n`),
  });
  if (/ missing$/m.test(known.stdout.toString("latin1"))) {
    throw new GithubRelayRejection("invalid_objects", "コミットに含まれないオブジェクトが bundle に入っています");
  }
}

/** 中身を読む前に、展開後のサイズを合計する */
async function checkExpandedSize(input: InspectInput, changes: readonly RawChange[], run: RunNamed): Promise<void> {
  const { limits } = input;
  const reachable = await run("オブジェクトの一覧", [
    "rev-list",
    "--objects",
    "--no-object-names",
    input.commit,
    `^${input.parent}`,
  ]);
  const needed = new Set(reachable.stdout.toString("latin1").trim().split("\n"));
  if (!reachable.overflow) await rejectUnneeded(input, needed, run);
  const oids = new Set([...needed, ...input.received, ...blobOids(changes)]);
  if (reachable.overflow || oids.size > limits.objects + limits.files * 2) throw tooLarge("オブジェクトの数");
  const sizes = await run("オブジェクトのサイズ確認", ["cat-file", "--batch-check=%(objectsize)"], {
    stdin: Buffer.from(`${[...oids].join("\n")}\n`),
  });
  let total = 0;
  for (const line of sizes.stdout.toString("latin1").trim().split("\n")) {
    if (!/^\d+$/.test(line)) {
      throw new GithubRelayRejection("invalid_objects", "コミットに必要なオブジェクトが足りません");
    }
    total += Number(line);
  }
  if (total > limits.expandedBytes)
    throw tooLarge(`展開後の合計は ${Math.floor(limits.expandedBytes / 1024 ** 2)} MiB まで`);
}

async function readBlobs(
  input: InspectInput,
  changes: readonly RawChange[],
  run: RunNamed,
): Promise<Map<string, Buffer>> {
  const oids = blobOids(changes);
  const result = await run("ファイルの読み取り", ["cat-file", "--batch"], {
    stdin: Buffer.from(`${oids.join("\n")}\n`),
    maxOutputBytes: input.limits.expandedBytes + oids.length * 128,
  });
  if (result.overflow) throw tooLarge("ファイルの合計サイズ");
  const blobs = new Map<string, Buffer>();
  let offset = 0;
  while (offset < result.stdout.length) {
    const lineEnd = result.stdout.indexOf(10, offset);
    const [oid, type, size] = result.stdout.toString("latin1", offset, lineEnd).split(" ");
    if (type !== "blob")
      throw new GithubRelayRejection("invalid_objects", "ファイル以外のオブジェクトが含まれています");
    const start = lineEnd + 1;
    blobs.set(oid!, result.stdout.subarray(start, start + Number(size)));
    offset = start + Number(size) + 1;
  }
  return blobs;
}

/** 行に分けるとメモリが何倍にも増えるため、バイト列のまま数える */
function checkTextSize(
  changes: readonly RawChange[],
  blobs: ReadonlyMap<string, Buffer>,
  limits: GithubRelayLimits,
): void {
  let lines = 0;
  let contentBytes = 0;
  for (const change of changes) {
    contentBytes += blobs.get(change.newOid)?.length ?? 0;
    for (const oid of [change.oldOid, change.newOid]) {
      const blob = blobs.get(oid);
      for (let at = blob?.indexOf(10) ?? -1; at !== -1; at = blob!.indexOf(10, at + 1)) {
        lines += 1;
        if (lines > limits.lines) throw tooLarge(`変更するファイルの合計は ${limits.lines} 行まで`);
      }
    }
  }
  if (contentBytes > limits.contentBytes) {
    throw tooLarge(`変更後のファイルの合計は ${Math.floor(limits.contentBytes / 1024 ** 2)} MiB まで`);
  }
}

/** 公開してよい内容かを確かめ、変更後の本文を返す */
function rejectContent(change: RawChange, blobs: ReadonlyMap<string, Buffer>): string {
  const { path } = change;
  const textOf = (mode: string, oid: string): string => {
    if (mode === NO_MODE) return "";
    const text = decodeText(blobs.get(oid) ?? Buffer.of(0));
    if (text === undefined) {
      throw new GithubRelayRejection(
        "binary",
        `バイナリと、UTF-8 以外のファイルは扱えません。コミットから外してください: ${path}`,
      );
    }
    if (text.startsWith(LFS_POINTER)) {
      throw new GithubRelayRejection("lfs", `Git LFS のファイルは扱えません。コミットから外してください: ${path}`);
    }
    return text;
  };
  const known = new Set(textOf(change.oldMode, change.oldOid).split("\n"));
  const text = textOf(change.newMode, change.newOid);
  for (const [index, line] of text.split("\n").entries()) {
    if (known.has(line)) continue;
    const secret = detectSecretContent(line);
    if (secret) {
      throw new GithubRelayRejection(
        "secret",
        `${secret}らしい文字列があります。コミットから取り除いてください: ${path}:${index + 1}`,
      );
    }
    if (path.endsWith(".gitattributes") && LFS_ATTRIBUTE.test(line)) {
      throw new GithubRelayRejection("lfs", `Git LFS の設定は追加できません: ${path}:${index + 1}`);
    }
  }
  return text;
}
