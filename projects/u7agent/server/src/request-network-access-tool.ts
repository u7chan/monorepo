/**
 * 外向き TCP 443 承認ツール (質問文・選択肢は BFF 固定、モデルは `host` と `reason` のみ指定)。
 * 承認記録は回答受理時に SessionStore が行い、ここは戻り値から確定しない (`docs/sandbox.md`)。
 */
import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ASK_USER_QUESTION_MAX, type AskUserAnswer, type AskUserQuestion } from "./schema";
import type { AskUserToolDetails } from "./ask-user-tool";
import type { NetworkAccessMode } from "./network-access";
import { REQUEST_NETWORK_ACCESS_TOOL_NAME } from "./wait-total";

export { REQUEST_NETWORK_ACCESS_TOOL_NAME };

export const REQUEST_NETWORK_ACCESS_DESCRIPTION =
  "Ask the user to allow outbound HTTPS (port 443) from bash for this conversation. " +
  "The user answers in a card, so the run stays running until they allow or deny it.";

export const REQUEST_NETWORK_ACCESS_GUIDELINES = [
  "Call this only after an outbound HTTPS connection from bash failed with a permission error (EACCES) or a connection error you believe is the egress policy.",
  "Put the host you need to reach in `host` (for example `ja.wikipedia.org`) and explain what you fetch and why in `reason`, in one or two sentences without repeating the host. The question and the choices are fixed by the app.",
  "After the user allows it, retry the same command. If they deny it, continue without network access and ask again only after the user sends a new instruction. A denial blocks that host; another host is a new question.",
];

/** カードの見出し。質問文と選択肢はここで固定する (モデルに書かせない) */
export const NETWORK_ACCESS_QUESTION_HEADER = "外部通信の許可";
export const NETWORK_ACCESS_QUESTION = "この通信を許可しますか？";
export const NETWORK_ACCESS_NOTIFICATION = "この会話で、外部への HTTPS 通信（443）をすべて許可しますか？";
export const NETWORK_ACCESS_APPROVE_LABEL = "許可";
export const NETWORK_ACCESS_DENY_LABEL = "拒否";

/** 接続先として表示する文字列の上限 (DNS の最長ホスト名) */
const NETWORK_ACCESS_HOST_MAX = 253;

/** 理由文からホスト名を拾う。`host` を書かなかったモデルと、`host` を持たない保存済みの args のための控え */
const HOST_IN_REASON = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})\b/i;

/** ホスト名として出せる文字だけか。資格情報や別の秘密値が混ざった表記はチップに出さない */
const HOST_NAME_ONLY = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

/** 接続先の表記ゆれ (scheme / userinfo / path / port) を落とす。チップにはホスト名だけを出す */
export function normalizeNetworkAccessHost(raw: string): string {
  const withoutScheme = raw.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const authority = withoutScheme.split(/[/?#]/)[0] ?? "";
  // userinfo は承認の対象ではない。秘密 URL の資格情報をホスト名として残さない
  const withoutUserInfo = authority.slice(authority.lastIndexOf("@") + 1);
  const host = withoutUserInfo.replace(/:\d{1,5}$/, "").slice(0, NETWORK_ACCESS_HOST_MAX);
  return HOST_NAME_ONLY.test(host) ? host : "";
}

/**
 * `host` / `reason` から固定 1 問を組む (`run-events`・payload・`session-projection` の 3 経路で共用)。
 * 承認カードは `"\n\n"` で見出しと説明に割る (docs/ask-user.md)。
 */
export function networkAccessQuestions(reason: string, host?: string): AskUserQuestion[] {
  const detail = reason.trim().slice(0, ASK_USER_QUESTION_MAX);
  const target = normalizeNetworkAccessHost(host ?? "") || (HOST_IN_REASON.exec(detail)?.[1] ?? "");
  return [
    {
      header: NETWORK_ACCESS_QUESTION_HEADER,
      question: detail === "" ? NETWORK_ACCESS_QUESTION : `${NETWORK_ACCESS_QUESTION}\n\n${detail}`,
      ...(target === "" ? {} : { host: target }),
      type: "choice",
      options: [{ label: NETWORK_ACCESS_APPROVE_LABEL }, { label: NETWORK_ACCESS_DENY_LABEL }],
    },
  ];
}

/** 通知の本文。許可は宛先を問わず 443 を開くため、接続先だけの許可に読める文にしない */
export function networkAccessNotificationText({ question, host }: AskUserQuestion): string {
  const [, ...detail] = question.split("\n\n");
  return [NETWORK_ACCESS_NOTIFICATION, ...(host === undefined ? [] : [`接続先: ${host}`]), ...detail].join("\n");
}

/**
 * モデルの引数 (または保存された args) から質問を導出する。`reason` が文字列でない形は壊れた引数として
 * undefined を返し、DTO には載せない。`reason` の省略は空文字として扱う (説明の無い承認要求を許す)。
 */
export function deriveNetworkAccessQuestions(raw: unknown): AskUserQuestion[] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { reason, host } = raw as { reason?: unknown; host?: unknown };
  if (reason !== undefined && typeof reason !== "string") return undefined;
  if (host !== undefined && typeof host !== "string") return undefined;
  return networkAccessQuestions(typeof reason === "string" ? reason : "", typeof host === "string" ? host : undefined);
}

export interface NetworkAccessHost {
  /** このセッションが 443 を開いてよいか。exec のたびに解決する */
  allows(sessionId: string, ownerSessionId?: string): boolean;
  /** 会話の実効モード。`allow` (自動を含む) は質問せずに許可、`deny` は承認しても開かない */
  mode(sessionId: string | undefined): NetworkAccessMode;
  /** この会話がすでに承認済みか (停止・削除・sweep で戻る) */
  isApproved(sessionId: string): boolean;
  /** この接続先が、新しいユーザー入力を待つ拒否の状態か。世代の比較は SessionStore が持つ */
  isDenied(sessionId: string, host: string): boolean;
  /** 承認の質問を 1 問だけ出し、回答まで待つ。待機の所有は SessionStore 側 */
  ask(
    sessionId: string,
    toolCallId: string,
    questions: AskUserQuestion[],
    signal: AbortSignal | undefined,
  ): Promise<AskUserAnswer[]>;
}

/** セッションの登録名へ足す。公開の判定は `sessionToolPlan` の `enabled` と同じにする */
export function withRequestNetworkAccessTool(base: readonly string[], enabled: boolean): string[] {
  return enabled ? [...base, REQUEST_NETWORK_ACCESS_TOOL_NAME] : [...base];
}

const requestNetworkAccessSchema = Type.Object({
  host: Type.Optional(
    Type.String({
      description:
        "Host you need to reach, e.g. `ja.wikipedia.org`. Shown as the target of the approval card; do not repeat it in reason.",
    }),
  ),
  reason: Type.String({
    description:
      "Why you need outbound HTTPS, in one or two sentences (what you fetch and what for). Shown under the fixed question.",
  }),
});
type RequestNetworkAccessParams = Static<typeof requestNetworkAccessSchema>;

/** 拒否済みの接続先へ、ユーザー入力を挟まずに再要求されたときの 1 文 */
const DENIED_TEXT =
  "この接続先はユーザーが拒否しました。ユーザーの新しい指示を待ってください。別の接続先ならあらためて承認を求められます。";

/** 接続先が分からない要求の 1 文。何を許可するか分からないカードを作らない */
const HOST_REQUIRED_TEXT = "接続先のホストを特定できませんでした。host に接続先を書いて、もう一度呼び出してください。";

/**
 * 承認カードを出すかどうかと、出さない理由。ツール本体とライブ配信が同じ判定を通る
 * (投影だけ別条件にすると、カードを出さなかった要求が UI にだけ残る)
 */
export type NetworkAccessOutcome =
  | { kind: "ask"; sessionId: string; host: string }
  | { kind: "always-allow" }
  | { kind: "always-deny" }
  | { kind: "already-approved" }
  | { kind: "no-session" }
  | { kind: "no-host" }
  | { kind: "denied" };

export function networkAccessOutcome(input: {
  mode: NetworkAccessMode;
  sessionId: string | undefined;
  host: string | undefined;
  approved: boolean;
  isDenied: (sessionId: string, host: string) => boolean;
}): NetworkAccessOutcome {
  // 承認が要らない / 承認しても開かないモードではカードを出さない (押しても何も変わらない質問をしない)
  if (input.mode === "allow") return { kind: "always-allow" };
  if (input.mode === "deny") return { kind: "always-deny" };
  // id を解決できないと承認を記録できない。開かないまま止める (fail-closed)
  if (input.sessionId === undefined) return { kind: "no-session" };
  // 承認済みならカードを出さない。拒否済みカードからの許可の直後や、モデルが承認の完了前に
  // 再要求したときに、済んだ判断を聞き直さない
  if (input.approved) return { kind: "already-approved" };
  if (input.host === undefined) return { kind: "no-host" };
  // 拒否の抑止はプロンプトの指示ではなくここで決める (モデルの再呼び出しを仕様で止める)
  if (input.isDenied(input.sessionId, input.host)) return { kind: "denied" };
  return { kind: "ask", sessionId: input.sessionId, host: input.host };
}

const OUTCOME_TEXT: Record<Exclude<NetworkAccessOutcome["kind"], "ask">, string> = {
  "always-allow": "この会話では外向き通信は承認なしで許可されています。同じ操作をもう一度実行してください。",
  "always-deny": "この環境では外向き通信は拒否されています。承認しても開きません。",
  "already-approved": "この会話では外向き通信が許可済みです。同じ操作をもう一度実行してください。",
  "no-session": "会話を特定できないため、この通信は許可できません。",
  "no-host": HOST_REQUIRED_TEXT,
  denied: DENIED_TEXT,
};

/**
 * カードを出さない結果に付ける印。引数からは「聞かなかった」ことを区別できないため、
 * 履歴の投影はこの印を正にしてカードを復元しない
 */
export function notAskedNetworkAccess(details: unknown): boolean {
  return typeof details === "object" && details !== null && (details as { notAsked?: unknown }).notAsked === true;
}

/** 承認の結果をモデルへ返す 1 文。選択肢のラベル文字列は解釈せず、`approval` の真偽だけを読む */
function resultText(approved: boolean): string {
  return approved
    ? "ユーザーが許可しました。同じ操作をもう一度実行してください。"
    : "ユーザーが拒否しました。外向き通信なしで続けてください。ユーザーが再実行を求めたら、もう一度承認を求めてください。";
}

export function createRequestNetworkAccessToolDefinitions(options: {
  enabled: boolean;
  /**
   * 承認の key になる SDK のセッション id。定義の生成時点では決まらない (永続化なしの会話は SDK が
   * 発行する) ため、実行のたびに解決する。
   */
  sessionId: () => string | undefined;
  host: NetworkAccessHost;
}): ToolDefinition[] {
  if (!options.enabled) return [];
  const definition: ToolDefinition<typeof requestNetworkAccessSchema> = {
    name: REQUEST_NETWORK_ACCESS_TOOL_NAME,
    label: REQUEST_NETWORK_ACCESS_TOOL_NAME,
    description: REQUEST_NETWORK_ACCESS_DESCRIPTION,
    promptSnippet: "Ask the user to allow outbound HTTPS from bash",
    promptGuidelines: [...REQUEST_NETWORK_ACCESS_GUIDELINES],
    parameters: requestNetworkAccessSchema,
    // codemode のスクリプトからは呼ばせない (ユーザーへの承認要求はモデル自身のターンでだけ行う)
    exposure: "model-only",
    async execute(toolCallId, params: RequestNetworkAccessParams, signal) {
      const questions = networkAccessQuestions(params.reason ?? "", params.host);
      const sessionId = options.sessionId();
      const outcome = networkAccessOutcome({
        mode: options.host.mode(sessionId),
        sessionId,
        // ホストはカードに出る値 (正規化済み) を正とし、拒否の記録と突き合わせる
        host: questions[0]?.host,
        approved: sessionId !== undefined && options.host.isApproved(sessionId),
        isDenied: (id, host) => options.host.isDenied(id, host),
      });
      if (outcome.kind !== "ask") {
        return {
          content: [{ type: "text", text: OUTCOME_TEXT[outcome.kind] }],
          details: { questions, answers: [], notAsked: true } satisfies AskUserToolDetails,
          // 常に許可の環境と承認済みの会話は失敗ではない (モデルに「止まった」と思わせない)
          ...(outcome.kind === "always-allow" || outcome.kind === "already-approved" ? {} : { isError: true }),
        };
      }
      let answers: AskUserAnswer[];
      try {
        answers = await options.host.ask(outcome.sessionId, toolCallId, questions, signal);
      } catch {
        // abort / 取り消しでは throw しない。details を残し、停止後の再読込でもカードを復元できるようにする
        return {
          content: [{ type: "text", text: "回答が得られないまま停止しました" }],
          details: { questions, answers: [] } satisfies AskUserToolDetails,
          isError: true,
        };
      }
      // 承認の記録は SessionStore が済ませている。ここは回答の写しだけを持つ
      return {
        content: [{ type: "text", text: resultText(answers[0]?.approval === true) }],
        details: { questions, answers } satisfies AskUserToolDetails,
      };
    },
  };
  return [definition];
}
