// ライブで積む応答カードと、ツールカードの持ち主を決める規則。履歴 / 実行 / ツールの各群が共有する。
import { rebuildToolBubbleIds, toolCardOf } from "../lib/chatHistory";
import { hasVisibleText } from "../lib/chatText";
import { isPendingAskUser, hasPublishFacts } from "../lib/askUser";
import { isToolHostBubble } from "../lib/chatTypes";
import type { Bubble, ToolCard } from "../lib/chatTypes";
import { skillLoadIdsOf } from "../lib/skillLoad";
import type { ToolCall } from "../types";
import type { ChatState } from "../lib/chatState";
import { appendBubble, runningAssistantAgentOf, updateBubble } from "./chatReducerShared";

/**
 * 本文なし応答のカードを、同じターンで次に確定した本文の応答へ寄せる。履歴の投影も同じ位置へ
 * 繰り上げるので、ライブが古い持ち主のままだと読み直した表示と所有者が食い違う。
 */
export function carryToolCardsToAnswers(
  bubbles: Bubble[],
  keepId: number | null,
): { bubbles: Bubble[]; dropped: Set<number> } {
  const targets = new Map<number, number>();
  let owners: Bubble[] = [];
  for (const bubble of bubbles) {
    if (bubble.role === "user") {
      owners = [];
      continue;
    }
    if (bubble.role !== "assistant") continue;
    // 確定した本文だけを繰り上げ先にする。ストリーミング中に移すと、保存前の再読み込みで戻る
    if (hasVisibleText(bubble.text) && (bubble.settled === true || bubble.entryId !== undefined)) {
      for (const owner of owners) targets.set(owner.id, bubble.id);
      owners = [];
      continue;
    }
    if (!hasVisibleText(bubble.text) && bubble.tools.length > 0) owners.push(bubble);
  }
  if (targets.size === 0) return { bubbles, dropped: new Set() };
  const carried = new Map<number, ToolCard[]>();
  const bubbleById = new Map(bubbles.map((bubble) => [bubble.id, bubble]));
  // 移し先に既にある call は足さない (履歴が assistant_end を追い越すと履歴由来のカードが先に載る)
  const knownOf = new Map<number, Set<string>>();
  const knownOn = (targetId: number): Set<string> => {
    const known = knownOf.get(targetId);
    if (known !== undefined) return known;
    const ids = new Set(bubbleById.get(targetId)?.tools.map((card) => card.id) ?? []);
    knownOf.set(targetId, ids);
    return ids;
  };
  for (const [ownerId, targetId] of targets) {
    const owner = bubbleById.get(ownerId);
    if (owner === undefined) continue;
    const known = knownOn(targetId);
    const moved = owner.tools.filter((card) => {
      if (known.has(card.id)) return false;
      known.add(card.id);
      return true;
    });
    if (moved.length === 0) continue;
    carried.set(targetId, [...(carried.get(targetId) ?? []), ...moved]);
  }
  const dropped = new Set<number>();
  const next: Bubble[] = [];
  for (const bubble of bubbles) {
    const moved = carried.get(bubble.id);
    if (moved !== undefined) {
      // 投影と同じく、繰り上げ分をこの応答の part より先に並べる
      next.push({ ...bubble, tools: [...moved, ...bubble.tools] });
      continue;
    }
    if (targets.has(bubble.id)) {
      // カードを移した本文なし応答は、履歴 item / 導出行 / 結末を持つときだけ器として残す
      if (
        bubble.id === keepId ||
        bubble.entryId !== undefined ||
        bubble.skillLoads.length > 0 ||
        bubble.turnEnd !== undefined
      ) {
        next.push({ ...bubble, tools: [] });
      } else {
        dropped.add(bubble.id);
      }
      continue;
    }
    next.push(bubble);
  }
  return { bubbles: next, dropped };
}

/** at は生成元イベントの時刻 */
export function ensureAssistant(state: ChatState, at?: number, assistantKey?: string): ChatState {
  if (state.currentAssistantId !== null && state.bubbles.some((b) => b.id === state.currentAssistantId)) {
    return state;
  }
  const next = appendBubble(state, "assistant", "", at);
  const bubbleId = next.nextId - 1;
  // ツール呼び出しだけの応答は usage の方が先に届くので、ここで作ったバブルへ回す
  const meta = assistantKey === undefined ? undefined : next.assistantMeta[assistantKey];
  const withMeta =
    next.pendingUsage || next.pendingMetrics || meta?.model !== undefined
      ? updateBubble(next, bubbleId, (bubble) => ({
          ...bubble,
          usage: next.pendingUsage,
          metrics: next.pendingMetrics,
          ...(meta?.model === undefined ? {} : { model: meta.model }),
        }))
      : next;
  return {
    ...withMeta,
    bubbles: withMeta.bubbles.map((bubble) =>
      bubble.id === bubbleId && assistantKey !== undefined ? { ...bubble, assistantId: assistantKey } : bubble,
    ),
    currentAssistantId: bubbleId,
    currentAssistantKey: assistantKey,
    toolTargetAssistantId: undefined,
    pendingUsage: undefined,
    pendingMetrics: undefined,
  };
}

/**
 * 応答IDが変わったら前のカードを閉じて新しいカードを開く。assistant_end を取りこぼしても
 * 次の delta が前の応答へ連結されないようにする
 */
export function openAssistantForKey(
  state: ChatState,
  at: number | undefined,
  assistantKey: string | undefined,
): ChatState {
  if (assistantKey === undefined) return ensureAssistant(state, at);
  if (state.currentAssistantId !== null) {
    const current = state.bubbles.find((bubble) => bubble.id === state.currentAssistantId);
    if (current !== undefined && current.assistantId !== assistantKey) {
      return ensureAssistant(
        {
          ...state,
          bubbles: state.bubbles.map((bubble) => (bubble.id === current.id ? { ...bubble, settled: true } : bubble)),
          currentAssistantId: null,
          currentAssistantKey: undefined,
          toolTargetAssistantId: current.id,
        },
        at,
        assistantKey,
      );
    }
  }
  return ensureAssistant(state, at, assistantKey);
}

export function attachCardTo(state: ChatState, card: ToolCard, bubbleId: number): ChatState {
  return {
    ...updateBubble(state, bubbleId, (bubble) => ({ ...bubble, tools: [...bubble.tools, card] })),
    toolBubbleIds: { ...state.toolBubbleIds, [card.id]: bubbleId },
  };
}

/**
 * 今の run の「ツールだけの host」。確定履歴は同ターンの次の本文 item へ繰り上げるため、本文が
 * 現れるまで 1 枚に溜める (待機エコーが後ろに積まれるので配列の末尾ではなく host の印で引く)。
 */
export function toolHostOf(bubbles: Bubble[]): Bubble | undefined {
  for (let index = bubbles.length - 1; index >= 0; index -= 1) {
    const bubble = bubbles[index];
    if (isToolHostBubble(bubble) && !hasVisibleText(bubble.text)) return bubble;
  }
  return undefined;
}

/**
 * run 中の host (本文 item を引き取った後も含む)。溜め先 (`toolHostOf`) と違い本文の有無を問わず、
 * 本文の補完先にしない対象を引く
 */
function markedToolHostOf(bubbles: Bubble[]): Bubble | undefined {
  for (let index = bubbles.length - 1; index >= 0; index -= 1) {
    if (isToolHostBubble(bubbles[index])) return bubbles[index];
  }
  return undefined;
}

/**
 * ツールカードを溜める host を用意する (あれば同じカードへ積む)。host は本文 item ではないので
 * `currentAssistantId` にはせず、usage / metrics は表示行が無いため保留値を捨てる。
 */
export function ensureToolHost(state: ChatState, at?: number): { state: ChatState; id: number } {
  const existing = toolHostOf(state.bubbles);
  if (existing !== undefined) {
    return {
      state: { ...state, toolTargetAssistantId: existing.id, pendingUsage: undefined, pendingMetrics: undefined },
      id: existing.id,
    };
  }
  const appended = appendBubble(state, "assistant", "", at);
  const id = appended.nextId - 1;
  // 本文を持たない応答の usage / metrics は表示する item が無いので、host へ写さない。
  // run id は履歴の照合で使う (本文を持たないので、空文字の一致だけで別ターンへ対応付けさせない)
  return {
    state: {
      ...appended,
      bubbles: appended.bubbles.map((bubble) =>
        bubble.id === id
          ? {
              ...bubble,
              host: true as const,
              ...(state.currentRunId === undefined ? {} : { runId: state.currentRunId }),
            }
          : bubble,
      ),
      toolTargetAssistantId: id,
      pendingUsage: undefined,
      pendingMetrics: undefined,
    },
    id,
  };
}

/** assistant_end を取りこぼしても、次の応答のツールを前の応答へ混ぜない (本文の補完先も外す) */
export function closeCurrentAssistant(state: ChatState): ChatState {
  if (state.currentAssistantId === null) return state;
  const id = state.currentAssistantId;
  return {
    ...state,
    bubbles: state.bubbles.map((bubble) => (bubble.id === id ? { ...bubble, settled: true } : bubble)),
    currentAssistantId: null,
    currentAssistantKey: undefined,
    toolTargetAssistantId: id,
  };
}

function mergeToolCards(first: readonly ToolCard[], second: readonly ToolCard[]): ToolCard[] {
  const merged = [...first];
  const indexById = new Map(first.map((card, index) => [card.id, index]));
  for (const card of second) {
    const index = indexById.get(card.id);
    if (index === undefined) {
      indexById.set(card.id, merged.length);
      merged.push(card);
      continue;
    }
    const existing = merged[index];
    // 同じ call は確定済み / 出力ありを優先し、古い実行中の断片で上書きしない
    const incomingAhead =
      (existing.phase === "running" && card.phase !== "running") || (existing.output === "" && card.output !== "");
    merged[index] = incomingAhead
      ? { ...existing, ...card }
      : {
          ...existing,
          ...(existing.endedAt === undefined && card.endedAt !== undefined ? { endedAt: card.endedAt } : {}),
          ...(existing.questions === undefined && card.questions !== undefined ? { questions: card.questions } : {}),
          ...(existing.answers === undefined && card.answers !== undefined ? { answers: card.answers } : {}),
          ...(existing.publish === undefined && card.publish !== undefined ? { publish: card.publish } : {}),
          ...(existing.pullRequest === undefined && card.pullRequest !== undefined
            ? { pullRequest: card.pullRequest }
            : {}),
          ...(existing.githubComment === undefined && card.githubComment !== undefined
            ? { githubComment: card.githubComment }
            : {}),
          ...(existing.githubReview === undefined && card.githubReview !== undefined
            ? { githubReview: card.githubReview }
            : {}),
          ...(existing.githubIssue === undefined && card.githubIssue !== undefined
            ? { githubIssue: card.githubIssue }
            : {}),
        };
  }
  return merged;
}

function mergeSkillLoads(first: Bubble["skillLoads"], second: Bubble["skillLoads"]): Bubble["skillLoads"] {
  const merged = [...first];
  const seen = new Set(first.map((load) => load.id));
  for (const load of second) {
    if (seen.has(load.id)) continue;
    seen.add(load.id);
    merged.push(load);
  }
  return merged;
}

function isMergeableToolOnly(bubble: Bubble): boolean {
  return (
    bubble.role === "assistant" &&
    !hasVisibleText(bubble.text) &&
    bubble.turnEnd === undefined &&
    (bubble.tools.length > 0 || bubble.skillLoads.length > 0)
  );
}

function mergeToolOnlyBubble(first: Bubble, second: Bubble): Bubble {
  const merged: Bubble = {
    ...first,
    tools: mergeToolCards(first.tools, second.tools),
    skillLoads: mergeSkillLoads(first.skillLoads, second.skillLoads),
    ...(first.settled === true || second.settled === true ? { settled: true } : {}),
  };
  const entryId = first.entryId ?? second.entryId;
  if (entryId !== undefined) merged.entryId = entryId;
  const assistantId = second.assistantId ?? first.assistantId;
  if (assistantId !== undefined) merged.assistantId = assistantId;
  const context = first.context ?? second.context;
  if (context !== undefined) merged.context = context;
  const agent = second.agent ?? first.agent;
  if (agent !== undefined) merged.agent = agent;
  const model = second.model !== undefined ? second.model : first.model;
  if (model !== undefined) merged.model = model;
  const at = second.at ?? first.at;
  if (at !== undefined) merged.at = at;
  const usage = second.usage ?? first.usage;
  if (usage !== undefined) merged.usage = usage;
  const metrics = second.metrics ?? first.metrics;
  if (metrics !== undefined) merged.metrics = metrics;
  const turnEnd = second.turnEnd ?? first.turnEnd;
  if (turnEnd !== undefined) merged.turnEnd = turnEnd;
  const runId = second.runId ?? first.runId;
  if (runId !== undefined) merged.runId = runId;
  const sendId = second.sendId ?? first.sendId;
  if (sendId !== undefined) merged.sendId = sendId;
  const legacy = first.legacy === true || second.legacy === true ? true : undefined;
  if (legacy === true) merged.legacy = true;
  return merged;
}

/**
 * run が終わったターンの本文なしツール応答を 1 枚へまとめ、host の印を外して確定する。
 * リロード後の履歴も同じく 1 item にまとまるため、ヘッダーとツール一覧の見え方が変わらない。
 */
export function settleToolHosts(state: ChatState): ChatState {
  const boundaries = new Set(state.dividers.map((marker) => marker.index));
  const bubbles: Bubble[] = [];
  const groupStarts: number[] = [];
  for (let index = 0; index < state.bubbles.length; index += 1) {
    const bubble = state.bubbles[index];
    // 本文なし host の所有者は、最後にカードを載せた応答にする (サーバーの履歴投影と同じ item の正)
    const ownerId = isToolHostBubble(bubble)
      ? [...bubble.tools]
          .reverse()
          .map((card) => state.runTools[card.id]?.assistantId)
          .find((id) => id !== undefined)
      : undefined;
    const clearedBase = isToolHostBubble(bubble)
      ? {
          ...bubble,
          settled: true,
          host: undefined,
          ...(!hasVisibleText(bubble.text) && ownerId !== undefined ? { assistantId: ownerId } : {}),
        }
      : bubble;
    const cleared =
      isMergeableToolOnly(clearedBase) && clearedBase.text !== "" ? { ...clearedBase, text: "" } : clearedBase;
    const previous = bubbles.at(-1);
    if (
      previous !== undefined &&
      !boundaries.has(index) &&
      isMergeableToolOnly(previous) &&
      isMergeableToolOnly(cleared)
    ) {
      bubbles[bubbles.length - 1] = mergeToolOnlyBubble(previous, cleared);
      continue;
    }
    groupStarts.push(index);
    bubbles.push(cleared);
  }
  const changed =
    bubbles.length !== state.bubbles.length || bubbles.some((bubble, index) => bubble !== state.bubbles[index]);
  if (!changed) return state;
  const dividers =
    bubbles.length === state.bubbles.length
      ? state.dividers
      : state.dividers.map((marker) => {
          const index = groupStarts.filter((start) => start < marker.index).length;
          return index === marker.index ? marker : { ...marker, index };
        });
  return { ...state, bubbles, dividers, toolBubbleIds: rebuildToolBubbleIds(bubbles) };
}

/**
 * 補完先 = 最後の user バブルより後にある最後の assistant バブル。無ければ undefined (保留)。
 * entryId の有無を問わず、履歴ページ適用後の確定バブルにもライブの生成中バブルにも補う。
 */
function currentTurnAssistantId(bubbles: Bubble[]): number | undefined {
  let lastUser = -1;
  for (let index = bubbles.length - 1; index >= 0; index -= 1) {
    if (bubbles[index].role === "user") {
      lastUser = index;
      break;
    }
  }
  for (let index = bubbles.length - 1; index > lastUser; index -= 1) {
    if (bubbles[index].role === "assistant") return bubbles[index].id;
  }
  return undefined;
}

/**
 * 本文を持たない応答は履歴 item に現れないため、所有者IDのカードを合成しないと ID 付きの call が
 * 結び付かず、再接続でツールカードが消える (本文の追記先は変えない)。
 */
function appendOwnedAssistant(state: ChatState, ownerKey: string | undefined): { state: ChatState; id: number } {
  const id = state.nextId;
  // 履歴 item を持たない応答なので、payload が応答単位で配るメタ情報だけを写す (run の開始時刻や
  // 再読み込み時刻で代用すると、生成時間の行が別の値になる)。無い項目はそのまま欠ける
  const meta = ownerKey === undefined ? undefined : state.assistantMeta[ownerKey];
  const usage = state.pendingUsage ?? meta?.usage;
  const metrics = state.pendingMetrics ?? meta?.metrics;
  const agent = runningAssistantAgentOf(state);
  const bubble: Bubble = {
    id,
    role: "assistant",
    text: "",
    tools: [],
    skillLoads: [],
    settled: true,
    ...(agent === undefined ? {} : { agent }),
    ...(ownerKey === undefined ? {} : { assistantId: ownerKey }),
    ...(meta?.at === undefined ? {} : { at: meta.at }),
    ...(meta?.model !== undefined ? { model: meta.model } : {}),
    ...(usage === undefined ? {} : { usage }),
    ...(metrics === undefined ? {} : { metrics }),
  };
  return {
    state: {
      ...state,
      bubbles: [...state.bubbles, bubble],
      nextId: id + 1,
      pendingUsage: undefined,
      pendingMetrics: undefined,
    },
    id,
  };
}

/**
 * run のツール状態を現在ターンの assistant バブルへ反映する。補完先が無ければ保持だけし、
 * ID で突き合わせて冪等にする (focus は実行中だけ。完了したターンへ向けると live のまま残る)。
 */
export function attachRunToolCards(state: ChatState, focus: boolean): ChatState {
  // 履歴が skillLoads として表示済みの呼び出しを live カードにすると、重複排除でバッジが消えた
  // 空の host だけが残る。応答IDも履歴側の本文 item と一致しないため、ここで除外する
  const historySkillIds = skillLoadIdsOf(state.bubbles);
  const calls = Object.values(state.runTools).filter(
    (call) => call.skill === undefined || !historySkillIds.has(call.id),
  );
  if (calls.length === 0) return state;
  // 本文を持たない応答のカードは、所有者ごとの空カードを作らず今ターンの host へ溜める。確定履歴は
  // 同じターンの次の表示可能な本文 item へ繰り上げるので、その item が現れるまで持ち主を決めない
  for (const call of calls) {
    if (call.assistantId === undefined || state.toolBubbleIds[call.id] !== undefined) continue;
    const owned = state.bubbles.some(
      (bubble) => bubble.role === "assistant" && bubble.assistantId === call.assistantId,
    );
    if (owned) continue;
    if (isPendingAskUser(call) && !hasPublishFacts(call)) {
      // 回答待ちの ask_user は本文も結果も無く履歴 item にならない。応答メタ (時刻 / usage) と
      // 応答IDを持つ空のカードを合成し、回答できる状態を再接続でも保つ
      state = appendOwnedAssistant(state, call.assistantId).state;
      continue;
    }
    const host = ensureToolHost(state);
    state = attachCardTo(host.state, toolCardOf(call), host.id);
  }
  // 開いている応答を優先し、無ければ assistant_end で閉じた応答へ付ける
  const existing = (id: number | null | undefined): id is number =>
    id !== undefined && id !== null && state.bubbles.some((bubble) => bubble.id === id);
  let targetId = existing(state.currentAssistantId)
    ? state.currentAssistantId
    : existing(state.toolTargetAssistantId)
      ? state.toolTargetAssistantId
      : currentTurnAssistantId(state.bubbles);
  // 本文も応答IDも持たない旧データの回答待ちでは補完先が無い。待機中は次のイベントが来ず
  // 自己回復しないので、ここだけ assistant バブルを合成する
  if (targetId === undefined) {
    if (!calls.some(isPendingAskUser)) return state;
    const appended = appendOwnedAssistant(state, undefined);
    state = appended.state;
    targetId = appended.id;
  }
  const attached = attachToolCalls(state, targetId, calls);
  // 閉じた応答を focus で開き直すと、次の delta がそのカードへ連結される。host は本文 item ではないので
  // 本文の補完先にしない (次の本文は host を引き取って同じカードを item にする)
  const target = state.bubbles.find((bubble) => bubble.id === targetId);
  const hostId = markedToolHostOf(state.bubbles)?.id;
  const focusable =
    targetId !== state.toolTargetAssistantId && target !== undefined && target.settled !== true && targetId !== hostId;
  return focus && focusable
    ? { ...attached, currentAssistantId: targetId, currentAssistantKey: target?.assistantId }
    : attached;
}

function attachToolCalls(state: ChatState, bubbleId: number, toolCalls: ToolCall[]): ChatState {
  let next = state;
  for (const call of toolCalls) {
    const card = toolCardOf(call);
    const existingBubbleId = next.toolBubbleIds[call.id];
    if (existingBubbleId !== undefined) {
      // 履歴と run が重なる瞬間は run の位相が正なので、所属バブルを保ってカードを更新する。
      next = updateBubble(next, existingBubbleId, (bubble) => ({
        ...bubble,
        tools: bubble.tools.map((existing) => (existing.id === call.id ? card : existing)),
      }));
      continue;
    }
    // 要求元の応答IDが分かるカードは、その応答が見つかるまで置かない (別の応答へ移さない)
    const ownerId =
      call.assistantId === undefined
        ? undefined
        : next.bubbles.find((bubble) => bubble.role === "assistant" && bubble.assistantId === call.assistantId)?.id;
    if (call.assistantId !== undefined && ownerId === undefined) continue;
    const targetId = ownerId ?? bubbleId;
    next = {
      ...updateBubble(next, targetId, (bubble) => ({ ...bubble, tools: [...bubble.tools, card] })),
      toolBubbleIds: { ...next.toolBubbleIds, [call.id]: targetId },
    };
  }
  return next;
}
