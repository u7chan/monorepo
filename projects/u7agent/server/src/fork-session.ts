/**
 * 会話の分岐 (forkSession) のうち、ファイルと保存の手順 (実行と巻き戻し) を持つ。どの失敗でどこまで
 * 戻すかをこの 1 module で追えるようにし、SessionStore には予約・確定・配信の順序だけを残す。
 * 競合の予約 (lifecycle / pendingMoves / deleting / closing) と record / descriptor / 送信キュー /
 * steering / run の所有は会話ストアに残す (docs/architecture.md の「所有者は 1 つに保つ」)。
 * ここからは port 越しにだけそれらへ触る。
 */
import { workspaceAbs } from "./app-paths";
import { httpError, messageFor } from "./errors";
import type { AgentPayloadInfo, AssistantAgent } from "./schema";
import type { SessionRecord } from "./session-record";
import {
  ASSISTANT_AGENT_FIELD,
  entrySendsFromJsonl,
  readSessionFile,
  removeSessionDir,
  sessionHeaderOf,
  SessionDamagedError,
  sessionJsonlPath,
  storedAssistantAgent,
  writeSessionDir,
  type PromptSnapshot,
  type SessionEntryLike,
  type SessionMeta,
} from "./session-store";
import { settledTitleAttemptOf, titleOriginOf, type TitleAttempt, type TitleOrigin } from "./session-title";

/** 手順が使う保存先。会話ストアの状態は含めない */
export interface ForkSessionFiles {
  storeDir: string;
  /** 子の header に書く cwd を解決するワークスペース root */
  rootCwd: string;
}

/** 手順が会話ストアへ要求する口。private を公開せずに切り出すための境界 */
export interface ForkSessionPort {
  /** 削除予約 / close。確定より前の各段の後でこれを見て、書いたものを戻す */
  isAborted(): boolean;
  /**
   * 親の作業フォルダの存在確認 (無ければ 409)。復元 (`load`) と `requireForkWorkdir` も同じ
   * 検査を使うため、409 への写像は会話ストアに残し、ここでは順序だけを持つ
   */
  requireParentWorkdir(workdir: string): Promise<void>;
  /** 親の未保存 entry を確定させる。失敗は文字列で返す (in-memory の実行は止めない) */
  saveParent(record: SessionRecord): Promise<string | undefined>;
  /** 親の保存キューを流す */
  flushParent(record: SessionRecord): Promise<boolean>;
  /** 応答と実行の実測を子の session_id へ写す。`runIds` は子の履歴に含まれる実行。失敗しても分岐を止めない */
  copyMetrics(fromId: string, toId: string, runIds: ReadonlySet<string>): void;
  /** 複製した実測行を消す (子の保存に失敗したときと、確定後の巻き戻し) */
  deleteMetrics(id: string): void;
  /** 確定点。子の descriptor を一覧へ入れる */
  registerChild(id: string, meta: SessionMeta): void;
  /** 巻き戻し。子の record / descriptor を外し、SDK セッションと購読を閉じる */
  releaseChild(id: string): void;
}

export interface ForkParentInput {
  parent: SessionRecord;
  /** 親の作業フォルダ (存在の確認に使う) */
  workdir: string;
  /** 受け付けた時点の末尾 entry。entry が無ければ undefined */
  boundaryId: string | undefined;
  legacyReplies?: { agent: AssistantAgent; entryIds: ReadonlySet<string> };
}

/**
 * 境界までを複製できる状態にする。親フォルダの確認 → 破損の検証 → 親の保存の確定 → 読み直し →
 * 境界までの切り出し。
 */
export async function copyForkEntries(
  files: ForkSessionFiles,
  port: ForkSessionPort,
  input: ForkParentInput,
): Promise<SessionEntryLike[]> {
  // 親の作業フォルダが無ければ、空フォルダを作らずに 409 で断る
  await port.requireParentWorkdir(input.workdir);
  if (port.isAborted()) throw httpError(404, "Session not found");
  // 破損した原本は writer の全体書直しで上書きされ得るため、必ず保存より前に検証する
  const before = await readSessionFile(files.storeDir, input.parent.id);
  if (before.parsed.kind === "damaged") {
    throw httpError(
      409,
      `${new SessionDamagedError(before.parsed.reason).message} (${sessionJsonlPath(input.parent.id, files.storeDir)})`,
    );
  }
  // live な親の未保存 entry を確定させる (検証の後。境界まではこの保存で読み直せる)
  const failure = await port.saveParent(input.parent);
  await port.flushParent(input.parent);
  const saveError = failure ?? input.parent.persistError ?? input.parent.writer?.error;
  if (saveError) throw httpError(500, `セッションの保存に失敗しました: ${saveError}`);
  if (port.isAborted()) throw httpError(404, "Session not found");
  const after = await readSessionFile(files.storeDir, input.parent.id);
  if (after.parsed.kind === "damaged") {
    throw httpError(500, "セッションの保存に失敗しました: 会話の記録を読み直せません");
  }
  const entries = after.parsed.kind === "ok" ? after.parsed.entries : [];
  const copied = copiedEntries(entries, input.boundaryId);
  if (!copied) throw httpError(500, "セッションの保存に失敗しました: 分岐の境界が記録に見つかりません");
  const legacy = input.legacyReplies;
  if (legacy === undefined) return copied;
  // 子のエージェントからは親の旧応答者を判別できないため、複製へ写す。
  return copied.map((entry) => {
    if (typeof entry.id !== "string" || !legacy.entryIds.has(entry.id)) return entry;
    if (storedAssistantAgent(entry[ASSISTANT_AGENT_FIELD]) !== undefined) return entry;
    return { ...entry, [ASSISTANT_AGENT_FIELD]: legacy.agent };
  });
}

/**
 * 境界 entry までの複製。境界が未指定 (境界の時点で entry 0 件) は空、指定された境界が
 * 読み直した記録に無ければ undefined (中途半端な履歴を子へ書かない)。
 */
function copiedEntries(entries: SessionEntryLike[], boundaryId: string | undefined): SessionEntryLike[] | undefined {
  if (boundaryId === undefined) return [];
  const index = entries.findIndex((entry) => entry.id === boundaryId);
  return index === -1 ? undefined : entries.slice(0, index + 1);
}

const PATH_NAME_CHAR = /[\p{L}\p{N}._~%+-]/u;

function replacePathPrefix(text: string, from: string, to: string): string {
  if (!text.includes(from)) return text;
  let result = "";
  let start = 0;
  for (;;) {
    const index = text.indexOf(from, start);
    if (index === -1) return result + text.slice(start);
    const before = index > 0 ? text[index - 1] : undefined;
    const after = text[index + from.length];
    const startsInPath = before !== undefined && (before === "/" || before === "\\" || PATH_NAME_CHAR.test(before));
    const continuesInPath = after !== undefined && after !== "/" && after !== "\\" && PATH_NAME_CHAR.test(after);
    result += text.slice(start, index);
    result += startsInPath || continuesInPath ? from : to;
    start = index + from.length;
  }
}

/**
 * 複製した entry 内の親の作業フォルダ / 添付の絶対パスを子の置き場へ書き換える。履歴の添付や
 * ツール出力が親のフォルダを指したままになると、親を消した後に子から開けなくなるため。
 */
export function rewriteForkedEntryPaths(
  entries: SessionEntryLike[],
  prefixes: readonly { from: string; to: string }[],
): SessionEntryLike[] {
  const rules = prefixes.filter(({ from, to }) => from !== "" && to !== "" && from !== to);
  if (rules.length === 0) return entries;
  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") {
      let next = value;
      for (const rule of rules) next = replacePathPrefix(next, rule.from, rule.to);
      return next;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)]));
    }
    return value;
  };
  return rewrite(entries) as SessionEntryLike[];
}

/** 子の meta へ写す親の値。record から読む分と、保存値 (meta) から読む分を分けて受け取る */
export interface ForkedSessionInput {
  /** 子の ID と作成時刻 */
  id: string;
  at: number;
  spaceId: string;
  /** 親の record。タイトルと要約の進行は保存値より record が新しい */
  parent: {
    id: string;
    title: string;
    titleOrigin: TitleOrigin;
    titleAttempt?: TitleAttempt;
    titleRequest?: string;
  };
  /** 親の SDK セッションの実効値。未指定は保存値へ落とす */
  model?: string;
  thinkingLevel?: string;
  /** agentId を指定したときだけ、現在の定義から作り直したスナップショット */
  agent?: { agentInfo: AgentPayloadInfo; promptSnapshot: PromptSnapshot };
}

/**
 * 子の meta。タイトル・由来・依頼本文・試行を親から写す。
 * 子は自分自身の作業フォルダ / 添付を持つ。ピン・通知・引き継ぎの記録・未送信は引き継がない。
 */
export function forkedSessionMeta(current: SessionMeta, input: ForkedSessionInput): SessionMeta {
  const model = input.model ?? current.model;
  const thinkingLevel = input.thinkingLevel ?? current.thinkingLevel;
  const attempt = settledTitleAttemptOf(input.parent.titleAttempt ?? current.titleAttempt);
  const titleRequest = input.parent.titleRequest ?? current.titleRequest;
  return {
    spaceId: input.spaceId,
    version: 1,
    id: input.id,
    title: input.parent.title || current.title,
    createdAt: input.at,
    lastUsedAt: input.at,
    // 表示件数は子を開いたときに実履歴から補正する (分岐の成否には影響しない)
    messageCount: current.messageCount,
    agentId: input.agent?.agentInfo.id ?? current.agentId,
    agent: input.agent?.agentInfo ?? current.agent,
    promptSnapshot: input.agent?.promptSnapshot ?? current.promptSnapshot,
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    // モデル / Effort と同じく会話の実効値を引き継ぐ (承認の記録はメモリだけなので引き継がない)
    ...(current.networkApproval ? { networkApproval: current.networkApproval } : {}),
    // 「GitHub への PR 作成」は引き継がない (分岐した会話はオフから始める)
    titleOrigin: input.parent.titleOrigin ?? titleOriginOf(current),
    // 親に試行が無ければ子も未試行 (一度も正常完了していないなら子の最初の完了で 1 回だけ要約され得る)。
    // pending は子だけ interrupted に終端化し、親の meta / titleTask は変えない
    ...(attempt ? { titleAttempt: attempt } : {}),
    ...(titleRequest ? { titleRequest } : {}),
    // 親が旧依頼を外した直後の分岐でも、子の最初の依頼から要約するため
    ...(!titleRequest && current.titleRequestStale ? { titleRequestStale: true as const } : {}),
    parentSessionId: input.parent.id,
    forkedAt: input.at,
  };
}

export interface ForkWriteInput {
  /** 子の ID */
  id: string;
  parentId: string;
  /** 確定点で保存する meta */
  meta: SessionMeta;
  entries: SessionEntryLike[];
  /** 子の header に書く cwd。分岐先の作業フォルダ */
  workdir: string;
}

/**
 * 子の store を書き、確定点を越える。実測の複製は表示用なので失敗しても分岐を止めない。
 * 保存に失敗したときは複製した実測を消し、子を残さない。
 */
export async function writeForkedSession(
  files: ForkSessionFiles,
  port: ForkSessionPort,
  input: ForkWriteInput,
): Promise<void> {
  // 実測は表示用。複製できなくても分岐は成功させる
  const runIds = new Set(
    [...entrySendsFromJsonl(input.entries).values()].flatMap((send) => (send.runId === undefined ? [] : [send.runId])),
  );
  port.copyMetrics(input.parentId, input.id, runIds);
  try {
    await writeSessionDir(files.storeDir, input.id, {
      meta: input.meta,
      header: sessionHeaderOf(input.meta, workspaceAbs(files.rootCwd, input.workdir)),
      entries: input.entries,
    });
  } catch (error) {
    port.deleteMetrics(input.id);
    throw httpError(500, `セッションの保存に失敗しました: ${messageFor(error)}`);
  }
  port.registerChild(input.id, input.meta);
}

/**
 * 確定後の巻き戻し。子の open に失敗したとき・open 中に DELETE されたときも、store だけの半端な
 * 会話を残さない。
 */
export async function discardForkedSession(files: ForkSessionFiles, port: ForkSessionPort, id: string): Promise<void> {
  port.releaseChild(id);
  port.deleteMetrics(id);
  await removeSessionDir(files.storeDir, id).catch(() => {});
}
