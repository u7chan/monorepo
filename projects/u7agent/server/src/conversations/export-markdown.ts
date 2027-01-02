/**
 * 会話 1 件を `conversation.md` と `meta.json` へ写す (SDK 不要。失敗試行は「除外」注記)。
 * マスクは session-projection.ts と同じ規則で、ツール出力・質問・回答・要約・未送信まで全文字列を通す。
 */
import { splitAttachedFiles } from "../attachments";
import { formatJstDateTime } from "../jst";
import { githubCommentOf, type GithubCommentRecord } from "../github-comment-card";
import { githubIssueOf, type GithubIssueRecord } from "../github-issue-card";
import { githubReviewOf, type GithubReviewRecord } from "../github-review-card";
import { githubPullRequestOf, type GithubPullRequestRecord } from "../github-pull-request-card";
import { publishCardOf, type PublishCard } from "../publish-approval";
import type { SecretMasker } from "../redact";
import {
  askUserAnswersOf,
  askUserQuestionsOf,
  classifySkillRead,
  contentText,
  cwdRelativePath,
} from "../session-projection";
import { CONTEXT_RESET_CUSTOM_TYPE } from "../pi-runtime";
import type { SessionEntryLike, SessionMeta, UnsentSend } from "../session-store";
import { ASK_USER_TOOL_NAME } from "../wait-total";
import { REQUEST_NETWORK_ACCESS_TOOL_NAME } from "../request-network-access-tool";
import { META_GAP } from "../meta-text.js";

/** 添付として画像を埋め込む拡張子。client の `IMAGE_EXTENSIONS` と同じ (SVG は同一オリジンで動くため含めない) */
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]);

/** 1 件のツール出力 / 引数の上限 (文字数)。マスクの後に切るので、境界で秘密の断片が残らない */
const BLOCK_TEXT_MAX = 20_000;

/** 同梱した添付へのリンク解決。同梱していない (OFF・実ファイル不在) ときは undefined を返す */
export interface ExportAttachmentLinks {
  resolve(attachmentPath: string): { href: string } | undefined;
}

export interface ConversationExportInput {
  meta: SessionMeta;
  /** 会話ストアの entry 列。履歴を出さない (`historySuppressed`) とき・壊れているときは空 */
  entries: readonly SessionEntryLike[];
  /** `session.jsonl` が壊れていて読めない理由。あれば本文の代わりにエラー注記を出す */
  damagedReason?: string;
  /** `handoffCleanup` / `historyCleanup` の片付け待ち。ディスク上の旧履歴は読まず 0 件で出す */
  historySuppressed?: boolean;
  unsent: readonly UnsentSend[];
  masker: SecretMasker;
  /** 会話の作業ディレクトリ (root 相対でなく、ツール引数のパスを畳むときの前置き) */
  cwd: string;
  attachments: ExportAttachmentLinks;
  /** 同梱したフォルダへの相対リンク (作業フォルダ・添付)。同梱しなかった種別は渡さない */
  folderLinks?: readonly { label: string; href: string }[];
  /** 先頭へ足す注記 (集計で見つけた警告)。単一会話エクスポートの冒頭注記に使う */
  notes?: readonly string[];
}

export interface ConversationExport {
  markdown: string;
  /** マスク済みの `meta.json` の中身 */
  meta: Record<string, unknown>;
  warnings: string[];
  messageCount: number;
}

type Role = "user" | "assistant" | "toolResult" | "bashExecution" | "system" | string;

interface BranchMessage {
  entry: SessionEntryLike;
  role: Role;
  message: Record<string, unknown>;
  /** UI と同じ状態。`excluded` は context_edit で外れた失敗試行、`reset` は文脈のリセットより前 */
  context: "active" | "summarized" | "excluded" | "reset";
}

function isContextResetEntry(entry: SessionEntryLike | undefined): boolean {
  return entry?.type === "custom" && entry.customType === CONTEXT_RESET_CUSTOM_TYPE;
}

/**
 * 末尾から `parentId` を辿って現行ブランチ (古い→新しい) を作る (循環・親欠落で打ち切り)。
 * 文脈のリセットは新 root のため、止めずに直前のブランチへ繋いで旧履歴を残す。
 */
export function currentBranch(entries: readonly SessionEntryLike[]): SessionEntryLike[] {
  const byId = new Map<string, SessionEntryLike>();
  const indexById = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (typeof entry.id === "string") {
      byId.set(entry.id, entry);
      indexById.set(entry.id, index);
    }
  });
  let start: SessionEntryLike | undefined = entries.at(-1);
  const segments: SessionEntryLike[][] = [];
  const seen = new Set<string>();
  while (start) {
    const segment: SessionEntryLike[] = [];
    let current: SessionEntryLike | undefined = start;
    let cycle = false;
    while (current) {
      if (typeof current.id === "string") {
        if (seen.has(current.id)) {
          cycle = true;
          break;
        }
        seen.add(current.id);
      }
      segment.push(current);
      const parentId: unknown = current.parentId;
      current = typeof parentId === "string" ? byId.get(parentId) : undefined;
    }
    segments.push(segment.reverse());
    const root = segment[0];
    const rootIndex = typeof root?.id === "string" ? indexById.get(root.id) : undefined;
    start = !cycle && isContextResetEntry(root) && rootIndex !== undefined ? entries[rootIndex - 1] : undefined;
  }
  return segments.reverse().flat();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function classifyBranch(branch: readonly SessionEntryLike[]): BranchMessage[] {
  const edited = new Set<string>();
  let latestCompaction = -1;
  let latestReset = -1;
  branch.forEach((entry, index) => {
    if (isContextResetEntry(entry)) latestReset = index;
  });
  branch.forEach((entry, index) => {
    if (entry.type === "context_edit" && typeof entry.targetId === "string") edited.add(entry.targetId);
    // リセットより前の圧縮は、いま効いている要約ではない
    if (entry.type === "compaction" && index > latestReset) latestCompaction = index;
  });
  let keepStart = -1;
  if (latestCompaction >= 0) {
    const firstKept = String(branch[latestCompaction]?.firstKeptEntryId ?? "");
    keepStart = firstKept === "" ? -1 : branch.findIndex((entry) => entry.id === firstKept);
    // firstKeptEntryId が metadata entry を指す・見つからないときは圧縮点以降だけが有効
    if (keepStart < 0) keepStart = latestCompaction;
  }
  const messages: BranchMessage[] = [];
  branch.forEach((entry, index) => {
    if (entry.type !== "message" || !isRecord(entry.message)) return;
    const role = typeof entry.message.role === "string" ? entry.message.role : "";
    const excluded = typeof entry.id === "string" && edited.has(entry.id);
    const context =
      index < latestReset
        ? "reset"
        : excluded
          ? "excluded"
          : latestCompaction >= 0 && index < keepStart
            ? "summarized"
            : "active";
    messages.push({ entry, role, message: entry.message, context });
  });
  return messages;
}

function fenced(text: string, language = ""): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

/** 長い出力の打ち切り。マスク済みの文字列だけを渡す */
function clip(text: string): string {
  if (text.length <= BLOCK_TEXT_MAX) return text;
  return `${text.slice(0, BLOCK_TEXT_MAX)}\n…（${text.length - BLOCK_TEXT_MAX} 文字を省略）`;
}

function summaryLine(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/[<>&]/g, (char) => (char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&amp;"))
    .slice(0, 160);
}

function details(summary: string, body: string): string {
  return `<details>\n<summary>${summaryLine(summary)}</summary>\n\n${body}\n\n</details>`;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

function timeLabel(at: unknown): string {
  return typeof at === "number" && Number.isFinite(at) ? `${META_GAP}${formatJstDateTime(at)}` : "";
}

/** user 本文と添付の注記を Markdown にする。同梱した実ファイルだけリンクにし、無いものは名前だけを並べる */
function userBody(text: string, input: ConversationExportInput): string {
  const masked = input.masker.mask(text);
  const split = splitAttachedFiles(masked);
  if (!split) return masked;
  const lines = split.files.map((path) => {
    const name = baseName(path);
    const link = input.attachments.resolve(path);
    if (!link) return `- ${name}`;
    return IMAGE_EXTENSIONS.has(extensionOf(name)) ? `- ![${name}](${link.href})` : `- [${name}](${link.href})`;
  });
  const files = lines.length > 0 ? `\n\n**添付ファイル**\n\n${lines.join("\n")}` : "";
  return `${split.text}${files}`;
}

function toolResultsById(branch: readonly BranchMessage[]): Map<string, Record<string, unknown>> {
  const results = new Map<string, Record<string, unknown>>();
  for (const item of branch) {
    if (item.role !== "toolResult") continue;
    const id = item.message.toolCallId;
    if (typeof id === "string") results.set(id, item.message);
  }
  return results;
}

function renderArgs(args: unknown, masker: SecretMasker, cwd: string): { summary: string; body: string } {
  const record = isRecord(args) ? args : {};
  if (typeof record.command === "string") {
    const command = masker.mask(record.command);
    return { summary: `$ ${command}`, body: fenced(clip(command), "bash") };
  }
  const path = record.path ?? record.file_path ?? record.filePath;
  let json = "";
  try {
    json = JSON.stringify(args, null, 2) ?? "";
  } catch {
    json = "";
  }
  const body = json === "" ? "" : fenced(clip(masker.mask(json)), "json");
  if (typeof path === "string") return { summary: cwdRelativePath(masker.mask(path), cwd), body };
  return { summary: "", body };
}

function renderAskUser(
  name: string,
  args: unknown,
  result: Record<string, unknown> | undefined,
  masker: SecretMasker,
): string {
  const questions = askUserQuestionsOf(name, args, masker) ?? [];
  const answers = askUserAnswersOf(name, result?.details, masker) ?? [];
  const lines: string[] = [];
  questions.forEach((question, index) => {
    lines.push(`- **Q${index + 1}.** ${question.question}`);
    for (const option of question.options ?? []) {
      lines.push(`  - ${option.label}${option.description ? `: ${option.description}` : ""}`);
    }
    const answer = answers[index];
    if (answer) {
      const picked = [...(answer.selected ?? []), ...(answer.text !== undefined ? [answer.text] : [])];
      lines.push(`  - **回答:** ${picked.length > 0 ? picked.join(", ") : "（回答なし）"}`);
    }
  });
  if (questions.length > 0 && answers.length === 0) lines.push("- **回答:** （回答なしで終了）");
  return details(`❓ ${name === ASK_USER_TOOL_NAME ? "質問" : "ネットワーク承認"}`, lines.join("\n"));
}

/** 公開の承認。カードと同じ事実のうち、後から読んで分かる最小限だけを書き出す */
function renderPublish({ publish, answers }: PublishCard): string {
  const { result } = publish;
  const lines = [
    `- **公開元:** \`${publish.sourcePath}\``,
    `- **内容:** ${publish.files} ファイル（${publish.target.kind === "create" ? "新規" : "更新"}）`,
    `- **回答:** ${answers?.[0]?.approval === undefined ? "（回答なしで終了）" : answers[0].approval ? "公開する" : "やめる"}`,
  ];
  if (result?.status === "published") lines.push(`- **URL:** ${result.url}`);
  else if (result?.status === "detached") {
    lines.push("- **結果:** 完了を待たずに停止（公開されている可能性があります。設定 → 共有 で確認）");
  } else if (result?.status === "unconfirmed") {
    lines.push(`- **結果:** 未確認（公開されている可能性があります。設定 → 共有 で確認）: ${result.message}`);
    if (result.url !== null) lines.push(`- **URL:** ${result.url}`);
  } else if (result?.status === "failed") lines.push(`- **結果:** 公開できませんでした（${result.message}）`);
  else if (result !== undefined) lines.push(`- **結果:** 公開していません（${result.message}）`);
  return details("🌐 公開の承認", lines.join("\n"));
}

/** PR 作成の承認。差分は GitHub で読めるので書き出さない */
function renderPullRequest({ pullRequest, answers }: GithubPullRequestRecord): string {
  const { result } = pullRequest;
  const approval = answers?.[0]?.approval;
  const { target } = pullRequest;
  const lines = [
    `- **宛先:** ${pullRequest.repository} の ${target ? `PR #${target.number}` : `\`${pullRequest.base}\``}`,
    `- **ブランチ:** \`${pullRequest.branch}\``,
    `- **題名:** ${pullRequest.title}`,
    `- **内容:** ${pullRequest.files.length} ファイル`,
    `- **回答:** ${approval === undefined ? "（回答なしで終了）" : approval ? (target ? "PR に追加" : "PR を作る") : "やめる"}`,
  ];
  if (result?.pullRequest) lines.push(`- **URL:** ${result.pullRequest.url}`);
  if (result && result.stage !== "completed") {
    lines.push(
      `- **結果:** ${target ? "PR への追加" : "PR の作成"}${result.stage === "failed" ? "に失敗しました" : "を確認できていません"}${result.error === null ? "" : `（${result.error}）`}`,
    );
  }
  return details(target ? "🔀 PR への追加の承認" : "🔀 PR 作成の承認", lines.join("\n"));
}

const COMMENT_STATUS = {
  waiting: "未着手",
  posting: "投稿中",
  posted: "投稿済み",
  not_posted: "投稿していません",
  needs_check: "投稿できたかを確認できていません",
} as const;

const quoted = (text: string): string[] => text.split(/\r?\n/).map((line) => `> ${line}`);

/** コメント投稿の承認。投稿した全文は、承認した内容として残す */
function renderComments({ githubComment, answers }: GithubCommentRecord): string {
  const { repository, pullRequest, comments, result } = githubComment;
  const approval = answers?.[0]?.approval;
  const lines = [
    `- **宛先:** ${repository} の ${pullRequest.issue ? "Issue" : "PR"} #${pullRequest.number}`,
    `- **回答:** ${approval === undefined ? "（回答なしで終了）" : approval ? "投稿する" : "やめる"}`,
    ...comments.flatMap(({ body, replyTo }, index) => {
      const state = result?.items[index];
      const target = replyTo ? `\`${replyTo.path}\` の指摘（${replyTo.url}）への返信` : "全体コメント";
      return [
        "",
        `**${index + 1}. ${target}**${state ? ` — ${COMMENT_STATUS[state.status]}${state.url ? ` ${state.url}` : ""}${state.error ? `（${state.error}）` : ""}` : ""}`,
        "",
        ...quoted(body),
      ];
    }),
  ];
  return details("💬 コメント投稿の承認", lines.join("\n"));
}

/** レビュー投稿の承認。残す範囲はコメント投稿と同じ */
function renderReview({ githubReview, answers }: GithubReviewRecord): string {
  const { repository, pullRequest, commitOid, body, comments, result } = githubReview;
  const approval = answers?.[0]?.approval;
  const lines = [
    `- **宛先:** ${repository} の PR #${pullRequest.number}（コミット \`${commitOid}\`）`,
    `- **回答:** ${approval === undefined ? "（回答なしで終了）" : approval ? "投稿する" : "やめる"}`,
    ...(result
      ? [
          `- **結果:** ${COMMENT_STATUS[result.status]}${result.url ? ` ${result.url}` : ""}${result.error ? `（${result.error}）` : ""}`,
        ]
      : []),
    "",
    ...quoted(body),
    ...comments.flatMap(({ path, side, line, startLine, body: text }, index) => {
      const range = `${side === "LEFT" ? "変更前" : "変更後"}の ${startLine === null ? "" : `${startLine}〜`}${line} 行`;
      return ["", `**${index + 1}. \`${path}\` ${range}**`, "", ...quoted(text)];
    }),
  ];
  return details("🔍 レビュー投稿の承認", lines.join("\n"));
}

const ISSUE_STATE = {
  open: "開いている",
  completed: "完了として閉じる",
  not_planned: "対応しないとして閉じる",
  duplicate: "重複として閉じている",
} as const;

/** Issue の起票と更新の承認。更新は、変えた項目だけを残す */
function renderIssue({ githubIssue, answers }: GithubIssueRecord): string {
  const { repository, issue, title, body, labels, state, before, result } = githubIssue;
  const approval = answers?.[0]?.approval;
  const names = (list: readonly string[]) => list.join("、") || "なし";
  const change = (from: string | undefined, to: string) => (from === undefined ? to : `${from} → ${to}`);
  const lines = [
    `- **宛先:** ${repository} の ${issue ? `Issue #${issue.number}（${issue.url}）` : "新しい Issue"}`,
    ...(title === null ? [] : [`- **題名:** ${change(before?.title, title)}`]),
    ...(labels === null ? [] : [`- **ラベル:** ${change(before ? names(before.labels) : undefined, names(labels))}`]),
    ...(state === null ? [] : [`- **状態:** ${ISSUE_STATE[state]}`]),
    `- **回答:** ${approval === undefined ? "（回答なしで終了）" : approval ? (issue ? "更新する" : "起票する") : "やめる"}`,
    ...(result
      ? [
          `- **結果:** ${ISSUE_STATUS[result.status]}${result.url ? ` ${result.url}` : ""}${result.error ? `（${result.error}）` : ""}`,
        ]
      : []),
    ...(body === null ? [] : ["", `**${before ? "更新後の本文" : "本文"}**`, "", ...quoted(body)]),
  ];
  return details(issue ? "📝 Issue 更新の承認" : "📝 Issue 起票の承認", lines.join("\n"));
}

const ISSUE_STATUS = {
  ...COMMENT_STATUS,
  posting: "書き込み中",
  posted: "書き込み済み",
  not_posted: "書き込んでいません",
  needs_check: "書き込めたかを確認できていません",
} as const;

function renderToolCall(
  part: Record<string, unknown>,
  results: Map<string, Record<string, unknown>>,
  input: ConversationExportInput,
): string | undefined {
  const id = typeof part.id === "string" ? part.id : "";
  const name = typeof part.name === "string" ? part.name : "";
  if (!name) return undefined;
  const result = results.get(id);
  const { masker, cwd } = input;
  if (name === ASK_USER_TOOL_NAME || name === REQUEST_NETWORK_ACCESS_TOOL_NAME) {
    return renderAskUser(name, part.arguments, result, masker);
  }
  const publishCard = publishCardOf(name, result?.details, masker);
  if (publishCard) return renderPublish(publishCard);
  const pullRequestCard = githubPullRequestOf(name, result?.details, masker);
  if (pullRequestCard) return renderPullRequest(pullRequestCard);
  const commentCard = githubCommentOf(name, result?.details, masker);
  if (commentCard) return renderComments(commentCard);
  const reviewCard = githubReviewOf(name, result?.details, masker);
  if (reviewCard) return renderReview(reviewCard);
  const issueCard = githubIssueOf(name, result?.details, masker);
  if (issueCard) return renderIssue(issueCard);
  const skill = classifySkillRead(part.arguments, { cwd, toolName: name });
  if (skill) {
    const failed = result?.isError === true ? "（失敗）" : "";
    return details(`📘 スキルを読み込み: ${masker.mask(skill.name)}${failed}`, `\`${masker.mask(skill.path)}\``);
  }
  const { summary, body } = renderArgs(part.arguments, masker, cwd);
  const output = result ? clip(masker.maskSafe(contentText(result.content))) : "";
  const parts = [body];
  if (result) {
    const label = result.isError === true ? "**出力 (エラー)**" : "**出力**";
    parts.push(output === "" ? `${label}\n\n（出力なし）` : `${label}\n\n${fenced(output)}`);
  } else {
    parts.push("（結果の記録なし）");
  }
  return details(`🔧 ${masker.mask(name)}${summary ? ` — ${summary}` : ""}`, parts.filter(Boolean).join("\n\n"));
}

function renderAssistant(
  item: BranchMessage,
  results: Map<string, Record<string, unknown>>,
  input: ConversationExportInput,
): string {
  const blocks: string[] = [];
  const content = item.message.content;
  if (typeof content === "string") {
    if (content !== "") blocks.push(input.masker.mask(content));
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part.type === "text" && typeof part.text === "string" && part.text !== "") {
        blocks.push(input.masker.mask(part.text));
      } else if (part.type === "toolCall") {
        const rendered = renderToolCall(part, results, input);
        if (rendered) blocks.push(rendered);
      }
    }
  }
  const model =
    typeof item.message.provider === "string" && typeof item.message.model === "string"
      ? `${META_GAP}${item.message.provider}/${item.message.model}`
      : "";
  const heading = `### Assistant${model}${timeLabel(item.message.timestamp)}`;
  return [heading, ...(blocks.length > 0 ? blocks : ["（本文なし）"])].join("\n\n");
}

function excludedNote(): string {
  return "> ⚠️ この応答は失敗した試行として取り消され、モデルのコンテキストからは除外されています。";
}

function contextNote(context: BranchMessage["context"]): string {
  if (context === "excluded") return `\n\n${excludedNote()}`;
  if (context === "reset") return `\n\n${resetNote()}`;
  return "";
}

function resetNote(): string {
  return "> ⚠️ この発言はコンテキストのクリアより前のもので、モデルには渡されていません。";
}

function renderMetaBlock(input: ConversationExportInput): string {
  const { meta, masker } = input;
  const lines = [
    `# ${masker.mask(meta.title || "(無題)")}`,
    "",
    `- 会話 ID: \`${meta.id}\``,
    `- 作成: ${formatJstDateTime(meta.createdAt)} (JST)`,
    `- 最終利用: ${formatJstDateTime(meta.lastUsedAt)} (JST)`,
    ...(meta.model ? [`- モデル: ${masker.mask(meta.model)}`] : []),
    ...(input.folderLinks ?? []).map((link) => `- ${link.label}: [開く](${link.href})`),
  ];
  return lines.join("\n");
}

/** `meta.json` 用に、構造を保ったまますべての文字列値をマスクする (キー名は構造なのでそのまま) */
function maskDeep(value: unknown, masker: SecretMasker): unknown {
  if (typeof value === "string") return masker.maskSafe(value);
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, masker));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskDeep(item, masker)]));
  }
  return value;
}

/** 純関数。副作用 (ファイルの読み書き・サンドボックス) を持たない */
export function renderConversationExport(input: ConversationExportInput): ConversationExport {
  const { masker } = input;
  const warnings: string[] = [];
  const sections: string[] = [renderMetaBlock(input)];
  for (const note of input.notes ?? []) sections.push(`> ⚠️ ${masker.mask(note)}`);

  let messageCount = 0;
  if (input.damagedReason !== undefined) {
    const reason = masker.mask(input.damagedReason);
    warnings.push(`session.jsonl を読めませんでした: ${reason}`);
    sections.push(`> ⚠️ 会話ログ (session.jsonl) が壊れていて読めません。本文は出力できません。\n> 理由: ${reason}`);
  } else if (input.historySuppressed) {
    warnings.push("片付け待ちの旧履歴があるため、履歴は出力していません");
    sections.push("> ⚠️ この会話は履歴の片付け待ちです。ディスク上の旧履歴は読まず、履歴 0 件として出力しています。");
  } else {
    const branch = currentBranch(input.entries);
    const messages = classifyBranch(branch);
    const results = toolResultsById(messages);
    const byEntry = new Map(messages.map((item) => [item.entry, item]));
    for (const entry of branch) {
      if (isContextResetEntry(entry)) {
        sections.push(
          ["---", "_ここでコンテキストをクリアしました。これより上の履歴はモデルに渡されていません。_", "---"].join(
            "\n\n",
          ),
        );
        continue;
      }
      if (entry.type === "compaction") {
        const summary = typeof entry.summary === "string" ? masker.maskSafe(entry.summary) : "";
        sections.push(
          [
            "---",
            "_ここまでの履歴は要約へ圧縮されました (compaction)。_",
            details("圧縮された要約", clip(summary) || "（要約なし）"),
            "---",
          ].join("\n\n"),
        );
        continue;
      }
      if (entry.type === "branch_summary") {
        const summary = typeof entry.summary === "string" ? masker.maskSafe(entry.summary) : "";
        sections.push(details("別ブランチの要約", clip(summary) || "（要約なし）"));
        continue;
      }
      const item = byEntry.get(entry);
      if (!item) continue;
      if (item.role === "user") {
        messageCount += 1;
        const note = contextNote(item.context);
        sections.push(
          `### User${timeLabel(item.message.timestamp)}\n\n${userBody(contentText(item.message.content), input)}${note}`,
        );
      } else if (item.role === "assistant") {
        messageCount += 1;
        const rendered = renderAssistant(item, results, input);
        const note = contextNote(item.context);
        sections.push(note === "" ? rendered : `${rendered}${note}`);
      } else if (item.role === "bashExecution") {
        const command = typeof item.message.command === "string" ? masker.mask(item.message.command) : "";
        const output = typeof item.message.output === "string" ? clip(masker.maskSafe(item.message.output)) : "";
        sections.push(
          details(`🔧 ユーザー実行: $ ${command}`, `${fenced(command, "bash")}\n\n${fenced(output || "（出力なし）")}`),
        );
      }
    }
  }

  if (input.unsent.length > 0) {
    const lines = input.unsent.map((send) => {
      const body = userBody(send.text, input);
      return `#### 未送信${timeLabel(send.at)}\n\n${body}`;
    });
    sections.push(["## 未送信の入力", ...lines].join("\n\n"));
  }

  const meta = maskDeep(input.meta, masker) as Record<string, unknown>;
  return { markdown: `${sections.join("\n\n")}\n`, meta, warnings, messageCount };
}
