/**
 * ask_user のカード状態と入力の純関数。カードの描画・「回答する」の有効条件・Composer の送信
 * ブロックが同じ判定を共有する (片方だけ変えると「回答済みなのに送信不可」が起きる)。
 */
import type { AskUserAnswer, AskUserQuestion, RunStatus, SessionNetworkAccess, ToolCall } from "../types";
import { REQUEST_NETWORK_ACCESS_TOOL_NAME } from "server/wait-total";
import type { ToolCard } from "./chatTypes";
import type { ConfirmRequest } from "./confirmDialog";

/** カードが承認の 2 択か。`ask_user` と同じカードを使い、描画だけを変える */
export function isApprovalCard(card: ToolCard): boolean {
  return card.name === REQUEST_NETWORK_ACCESS_TOOL_NAME;
}

/**
 * 承認カードの見出しと説明。サーバーは固定の質問文とモデルの理由を `"\n\n"` で連結して返すため、
 * 表示だけが見出し行と本文に割る (旧い保存データも同じ形)。
 */
export function splitApprovalQuestion(question: AskUserQuestion): { title: string; detail?: string } {
  const [title = question.question, ...rest] = question.question.split("\n\n");
  const detail = rest.join("\n\n").trim();
  return detail === "" ? { title } : { title, detail };
}

/** 承認の記録の文言。`false` (拒否) と `undefined` (未回答) を区別する */
export function approvalRecordLabel(answer: AskUserAnswer | undefined): string {
  if (answer?.approval === true) return "外部通信を許可";
  if (answer?.approval === false) return "外部通信を拒否";
  return "外部通信は未回答";
}

/** 拒否の回答を持つ承認カードか。拒否済みカードの救済はこの記録だけが対象 */
function deniedApprovalOf(card: ToolCard): AskUserAnswer | undefined {
  if (card.name !== REQUEST_NETWORK_ACCESS_TOOL_NAME) return undefined;
  const answer = card.answers?.find((item) => item.index === 0);
  return answer?.approval === false ? answer : undefined;
}

/**
 * 拒否済みの承認カードを、モデルを介さずに許可へ変えられるか。押せるのは現在の会話だけで、
 * 承認がまだ立っていないときだけ出す (押した後は payload の承認状態で消える)
 */
export function isRescuableApproval(card: ToolCard, networkAccess: SessionNetworkAccess | undefined): boolean {
  if (networkAccess?.mode !== "ask" || networkAccess.approved || networkAccess.approval === "auto") return false;
  return deniedApprovalOf(card) !== undefined && card.questions?.[0]?.host !== undefined;
}

/** 拒否した記録の会話が、いまは承認で開いているか (押した後 / 別タブ / 再読込) */
export function isRescuedApproval(card: ToolCard, networkAccess: SessionNetworkAccess | undefined): boolean {
  return networkAccess?.mode === "ask" && networkAccess.approved && deniedApprovalOf(card) !== undefined;
}

/**
 * 押した直後の「許可済み」表示 (done) を捨てるか。押した時点の payload から別の状態が届き、
 * 承認が立っていなければ、応答直後のつなぎより権威ある状態を優先する (停止・削除で戻る)。
 */
export function rescuedApprovalExpired(
  done: boolean,
  current: SessionNetworkAccess | undefined,
  atRescue: SessionNetworkAccess | undefined,
): boolean {
  return done && current !== atRescue && current?.approved !== true;
}

/** 救済の後も exec は自動で再試行されない。押した後の補足と、再読込後の記録に出す */
export const APPROVAL_RESCUE_NOTE = "この会話では外部通信を許可済みです。失敗したコマンドは再実行してください。";

/** 許可に変更で開く範囲。承認は会話単位で、接続先ごとではない */
export const APPROVAL_RESCUE_HINT = "この会話の外向き HTTPS (443) を開きます";

/**
 * SSE の status はリプレイされないため復帰の文言はクライアントが持ち、サーバーの run-events.ts と
 * 同じ文字列を二重に定義する (types.ts は型だけを再配布する契約)。
 */
export const ASK_USER_WAITING_TEXT = "回答を待っています…";

/** 質問ごとの入力。`skipped` は「回答しない」で、選択 / 自由記入とは排他 */
export type AskUserDraft = {
  selected: string[];
  text: string;
  skipped: boolean;
  /** 承認の 2 択だけが使う。`false` (拒否) と `undefined` (未回答) を区別する */
  approval?: boolean;
};

/** 質問を持ち、回答がまだ届かず、ツールも終わっていない = 回答待ち */
export function isPendingAskUser(call: ToolCall): boolean {
  return Boolean(call.questions?.length) && call.answers === undefined && !call.done;
}

/**
 * カード側 (ToolCard) の同じ判定。履歴ページのマージは runTools を持たないため、
 * 回答待ちのバブルをページ先頭へ繰り上げない判定にこれを使う。
 */
export function isPendingAskUserCard(card: ToolCard): boolean {
  return Boolean(card.questions?.length) && card.answers === undefined && card.phase === "running";
}

/** 公開の承認か。中身は実行の途中で載り、回答の後も公開が終わるまで実行が続く */
export function hasPublishFacts(
  card: Pick<ToolCard, "publish" | "pullRequest" | "githubComment" | "githubReview" | "githubIssue">,
): boolean {
  return (
    (card.publish ?? card.pullRequest ?? card.githubComment ?? card.githubReview ?? card.githubIssue) !== undefined
  );
}

/**
 * 履歴ページのマージで末尾に留めるカードか。公開の承認は回答の後も公開が終わるまで実行が続くため、
 * 回答済みになっても、ツールが終わるまでは手前へ繰り上げない。
 */
export function isOpenQuestionCard(card: ToolCard): boolean {
  return isPendingAskUserCard(card) || (hasPublishFacts(card) && card.phase === "running");
}

/**
 * 回答待ちの質問数 (カード数ではなく質問単位)。run が実行中のときだけ数える:
 * 終了後に残ったカードは回答できないため、送信をブロックし続けない。
 */
export function pendingAskUserQuestionCount(runTools: Record<string, ToolCall>, runStatus: RunStatus): number {
  if (runStatus !== "running") return 0;
  let count = 0;
  for (const call of Object.values(runTools)) {
    if (isPendingAskUser(call)) count += call.questions?.length ?? 0;
  }
  return count;
}

export function emptyAskUserDrafts(questions: readonly AskUserQuestion[]): AskUserDraft[] {
  return questions.map(() => ({ selected: [], text: "", skipped: false }));
}

/** 質問 1 つ分の入力 (questions の外を参照しないための安全な取り出し) */
export function askUserDraftAt(drafts: readonly AskUserDraft[], index: number): AskUserDraft {
  return drafts[index] ?? { selected: [], text: "", skipped: false };
}

/** 質問 1 つ分が回答済みか (「回答しない」は回答済みとして扱う) */
export function askUserDraftResolved(draft: AskUserDraft): boolean {
  return draft.approval !== undefined || draft.skipped || draft.selected.length > 0 || draft.text.trim() !== "";
}

/** 質問 1 つ分の選択数。自由記入も 1 件として数える (カードの「N 件選択」) */
export function askUserDraftSelectedCount(draft: AskUserDraft): number {
  if (draft.skipped) return 0;
  return draft.selected.length + (draft.text.trim() !== "" ? 1 : 0);
}

/** 質問を 1 つでも未入力のままにできない (「回答しない」は入力済みとして扱う) */
export function askUserDraftsComplete(drafts: readonly AskUserDraft[]): boolean {
  return drafts.every(askUserDraftResolved);
}

/** 未回答の質問数。閉じる操作の補足と確認が「回答なし」で送る件数として使う */
export function askUserUnresolvedCount(drafts: readonly AskUserDraft[]): number {
  return drafts.filter((draft) => !askUserDraftResolved(draft)).length;
}

/**
 * `from` の次 (末尾まで見て無ければ先頭) で最初の未回答の質問。1 枚ずつ出すカードが
 * 「送る前に未回答の質問へ戻す」ために使う (見つからなければ undefined)。
 */
export function nextUnresolvedAskUserIndex(drafts: readonly AskUserDraft[], from: number): number | undefined {
  for (let step = 1; step <= drafts.length; step += 1) {
    const index = (from + step) % drafts.length;
    if (!askUserDraftResolved(askUserDraftAt(drafts, index))) return index;
  }
  return undefined;
}

/** 閉じる操作の補足。未回答がある間だけ、閉じたときに残りが「回答なし」になることを示す */
export function askUserCloseNotice(unresolved: number): string | undefined {
  return unresolved > 0 ? `閉じると、未回答の質問 ${unresolved} 件は「回答なし」で送信されます。` : undefined;
}

/**
 * 未回答を残したまま閉じるときの確認。未回答が無いときは確認しない (送るのは回答済みの内容だけで、
 * 押し間違えで失うものが無い)。
 */
export function askUserCloseConfirmRequest(unresolved: number): ConfirmRequest | undefined {
  const notice = askUserCloseNotice(unresolved);
  if (notice === undefined) return undefined;
  return {
    kind: "confirm",
    title: "質問を閉じる",
    body: [`回答済みの内容はそのまま送信します。${notice}`],
    confirmLabel: "回答なしで送る",
  };
}

/** 閉じる確認の前後で見る、確定時点のカードの状態 */
export type AskUserCloseState = {
  cardId: string;
  /** カードがまだ回答待ちのフォームで、閉じる操作を受け付けるか (unmount / settle で false) */
  closable: boolean;
};

/** `✕` でカードを閉じるときの依存。確認と送信の実体は呼び出し側 (カード) が持つ */
export type AskUserCloseDeps = {
  /** 確認を開始したカードの toolCallId */
  cardId: string;
  drafts: readonly AskUserDraft[];
  /** 確定時点のカード。確認中に失効すると `closable` が false になる */
  state: () => AskUserCloseState;
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  send: (answers: AskUserAnswer[]) => Promise<void>;
};

/**
 * `✕` でカードを閉じる。未回答が残るときだけ確認を挟み、確定時にカードが失効していたら送らない
 * (確認中に会話が切り替わると古い `cardId` が飛ぶため、送る直前に生存を確かめる)。
 */
export async function closeAskUserCard(deps: AskUserCloseDeps): Promise<void> {
  const request = askUserCloseConfirmRequest(askUserUnresolvedCount(deps.drafts));
  if (request !== undefined && !(await deps.confirm(request))) return;
  const current = deps.state();
  if (!current.closable || current.cardId !== deps.cardId) return;
  await deps.send(askUserAnswersClosing(deps.drafts));
}

/**
 * カードを閉じたときの回答。回答済みはそのまま、未回答は「回答しない」にして送る
 * (入力を捨てない。閉じる操作で走っている質問を残さない)。
 */
export function askUserAnswersClosing(drafts: readonly AskUserDraft[]): AskUserAnswer[] {
  const closed = drafts.map((draft) =>
    askUserDraftResolved(draft) ? draft : { selected: [], text: "", skipped: true },
  );
  return askUserAnswersFromDrafts(closed);
}

/** 記録に出す 1 行。選択と自由記入を並べ、回答なしは undefined (表示側で「回答なし」を出す) */
export function askUserAnswerText(answer: AskUserAnswer | undefined): string | undefined {
  if (answer === undefined || answer.skipped === true) return undefined;
  // 承認は選択肢のラベルではなく真偽で持つ (ラベルは表示のためだけ)
  if (answer.approval !== undefined) return answer.approval ? "許可" : "拒否";
  const parts = [...(answer.selected ?? []), ...(answer.text ? [answer.text] : [])];
  return parts.length > 0 ? parts.join("、") : undefined;
}

/**
 * 送信された回答に中身が 1 つも無い (全問「回答しない」/ 中止の空回答 / 回答が未着)。行ごとの
 * 表示 (askUserAnswerText) と同じ規則で見る: `answers` の有無で見ると全問「回答しない」が素通りする。
 */
export function askUserAnsweredNothing(answers: readonly AskUserAnswer[] | undefined): boolean {
  return (answers ?? []).every((answer) => askUserAnswerText(answer) === undefined);
}

/** 送信する回答。index は質問の並びで振る (サーバーは index の集合が全質問と一致することを要求する) */
export function askUserAnswersFromDrafts(drafts: readonly AskUserDraft[]): AskUserAnswer[] {
  return drafts.map((draft, index) => {
    if (draft.approval !== undefined) return { index, approval: draft.approval };
    if (draft.skipped) return { index, skipped: true };
    const text = draft.text.trim();
    return {
      index,
      ...(draft.selected.length > 0 ? { selected: [...draft.selected] } : {}),
      ...(text !== "" ? { text } : {}),
    };
  });
}

/** 選択肢のトグル。multiSelect が false のときは 1 つだけ残す */
export function toggleAskUserOption(draft: AskUserDraft, label: string, multiSelect: boolean): AskUserDraft {
  const selected = multiSelect
    ? draft.selected.includes(label)
      ? draft.selected.filter((value) => value !== label)
      : [...draft.selected, label]
    : draft.selected.includes(label)
      ? []
      : [label];
  return { ...draft, selected, skipped: false };
}
