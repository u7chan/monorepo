/**
 * エージェントの公開ツールの承認。質問文・カードの中身の検証とマスク・拒否の記録を持つ。
 * 公開対象の取得と照合は `shared-contents.ts`、待機は SessionStore が持つ (docs/static-sharing-design.md#エージェントからの公開)。
 */
import { parseAskUserAnswers } from "./ask-user-tool";
import type { SecretMasker } from "./redact";
import { PublishApprovalSchema, type AskUserAnswer, type AskUserQuestion, type PublishApproval } from "./schema";
import { PUBLISH_STATIC_CONTENT_TOOL_NAME } from "./wait-total";

/** 質問文と選択肢はここで固定する (モデルに書かせない)。可否は `approval` の真偽だけで受ける */
export const PUBLISH_APPROVAL_QUESTIONS: readonly AskUserQuestion[] = [
  {
    header: "公開の承認",
    question: "この内容を公開しますか？",
    type: "choice",
    options: [{ label: "公開する" }, { label: "やめる" }],
  },
];

/** ツール結果の `details`。カードを出さずに断った結果は `publish` を持たない */
export interface PublishToolDetails {
  publish?: PublishApproval;
  answers?: AskUserAnswer[];
}

export interface PublishCard {
  questions: AskUserQuestion[];
  publish: PublishApproval;
  /** 停止・中止は空配列 (「回答なしで終了」) */
  answers?: AskUserAnswer[];
}

/** `details` からカードを復元する。引数からは導出しない (カードを出さずに断った呼び出しと区別できない) */
export function publishCardOf(toolName: string, details: unknown, masker: SecretMasker): PublishCard | undefined {
  if (toolName !== PUBLISH_STATIC_CONTENT_TOOL_NAME) return undefined;
  const parsed = PublishApprovalSchema.safeParse((details as PublishToolDetails | null | undefined)?.publish);
  if (!parsed.success) return undefined;
  const answers = parseAskUserAnswers(details)?.map(({ index, approval }) => ({
    index,
    ...(approval === undefined ? {} : { approval }),
  }));
  return {
    questions: [...PUBLISH_APPROVAL_QUESTIONS],
    publish: maskPublishApproval(parsed.data, masker),
    ...(answers === undefined ? {} : { answers }),
  };
}

/** `details` と待機の記録は content のマスクを通らないため、DTO に載せる前に必ず通す */
export function maskPublishApproval(value: PublishApproval, masker: SecretMasker): PublishApproval {
  const mask = (text: string): string => masker.mask(text);
  const maskFiles = (files: PublishApproval["released"]) => files.map((file) => ({ ...file, path: mask(file.path) }));
  const { target, agent, result } = value;
  return {
    ...value,
    directory: mask(value.directory),
    sourcePath: mask(value.sourcePath),
    target:
      target.kind === "create"
        ? target
        : {
            ...target,
            name: mask(target.name),
            publicUrl: target.publicUrl === null ? null : mask(target.publicUrl),
          },
    commonExcludeNames: value.commonExcludeNames.map(mask),
    savedExcludeNames: value.savedExcludeNames.map(mask),
    addedExcludeNames: value.addedExcludeNames.map(mask),
    autoExcluded: { ...value.autoExcluded, files: maskFiles(value.autoExcluded.files) },
    released: maskFiles(value.released),
    agent: {
      name: agent.name === null ? null : mask(agent.name),
      excludes: agent.excludes.map(({ name, reason }) => ({ name: mask(name), reason: mask(reason) })),
    },
    ...(result === undefined
      ? {}
      : {
          result:
            result.status === "published"
              ? { ...result, url: mask(result.url) }
              : result.status === "detached"
                ? result
                : result.status === "unconfirmed"
                  ? {
                      ...result,
                      url: result.url === null ? null : mask(result.url),
                      message: mask(result.message),
                    }
                  : { ...result, message: mask(result.message) },
        }),
  };
}

/** 制御文字に加えて、表示の並びを入れ替える文字 (bidi) と行区切りも落とす */
// oxlint-disable-next-line no-control-regex -- 制御文字そのものを取り除くための正規表現
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]+/g;

/**
 * エージェントが書いた 1 行の文を、表示と保存に使える形へ整える。除去の前後でマスクするのは、
 * 制御文字を挟んだ秘密値が除去でつながるため。切り詰めは最後に行い、マスクの前に値を割らない。
 */
export function sanitizeAgentText(raw: string | undefined, maxLength: number, masker: SecretMasker): string {
  const cleaned = masker.mask(masker.mask(raw ?? "").replace(UNSAFE_TEXT, " ")).trim();
  if (cleaned.length <= maxLength) return cleaned;
  let result = "";
  for (const char of cleaned) {
    if (result.length + char.length > maxLength - 1) break;
    result += char;
  }
  return `${result.trimEnd()}…`;
}

/**
 * 拒否した公開元 (会話 id -> 公開元 -> 拒否した時点の入力世代)。同じ世代のあいだは同じ公開元のカードを
 * 出さない。`name` や `shareId` をキーに含めないのは、引数の書き方で迂回させないため
 */
export class PublishDenials {
  readonly #denials = new Map<string, Map<string, number>>();

  record(sessionId: string, sourcePath: string, generation: number): void {
    const sources = this.#denials.get(sessionId) ?? new Map<string, number>();
    sources.set(sourcePath, generation);
    this.#denials.set(sessionId, sources);
  }

  isDenied(sessionId: string, sourcePath: string, generation: number): boolean {
    return this.#denials.get(sessionId)?.get(sourcePath) === generation;
  }

  clear(sessionId: string): void {
    this.#denials.delete(sessionId);
  }
}
