/**
 * 文脈の内訳 (`GET /api/sessions/:id/context`) の投影。プロバイダーは区分ごとのトークン数を返さないため、
 * 推定を合計へ比例配分する (docs/context-breakdown.md)。
 */
import { getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { contextUsageOf, type PiSessionLike } from "./pi-runtime";
import type { SecretMasker } from "./redact";
import type { ContextBreakdown, ContextBreakdownGroup, ContextBreakdownItem } from "./schema";

type SessionMessage = PiSessionLike["messages"][number];
type Transcript = Parameters<typeof getCurrentTools>[0];

const ASCII_CHARS_PER_TOKEN = 4.3;
const WIDE_TOKENS_PER_CHAR = 0.7;
/** SDK の estimateTokens が画像 1 枚に置く固定値 (4,800 文字 ÷ 4) */
const IMAGE_TOKENS = 1200;
const MAX_RESULT_TOOLS = 5;

export function estimateTextTokens(text: string): number {
  let wide = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0x7f) wide += 1;
  }
  return (text.length - wide) / ASCII_CHARS_PER_TOKEN + wide * WIDE_TOKENS_PER_CHAR;
}

function estimateContentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTextTokens(content);
  if (!Array.isArray(content)) return 0;
  let tokens = 0;
  for (const part of content as Array<Record<string, unknown>>) {
    if (part?.type === "text") tokens += estimateTextTokens(String(part.text ?? ""));
    else if (part?.type === "thinking") tokens += estimateTextTokens(String(part.thinking ?? ""));
    else if (part?.type === "image") tokens += IMAGE_TOKENS;
    else if (part?.type === "toolCall") {
      tokens += estimateTextTokens(`${String(part.name ?? "")}${JSON.stringify(part.arguments ?? {})}`);
    }
  }
  return tokens;
}

function textItem(label: string, text: string): ContextBreakdownItem[] {
  return text.trim() === "" ? [] : [{ label, tokens: estimateTextTokens(text), text }];
}

function plainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

const SECTION_LABELS: Record<string, string> = {
  rules: "ツールの使い方ルール",
  addendum: "u7agent の追加指示・エージェント設定",
  docs: "pi SDK のドキュメント案内",
};

function systemItems(content: string, sections: Record<string, string | null>): ContextBreakdownItem[] {
  const named = Object.entries(SECTION_LABELS).flatMap(([name, label]) => textItem(label, sections[name] ?? ""));
  const rest = Object.entries(sections).flatMap(([name, text]) =>
    text === null || name === "skills" || name in SECTION_LABELS ? [] : [text],
  );
  return [...named, ...textItem("ツール一覧・その他", [content, ...rest].filter(Boolean).join("\n\n"))];
}

const SKILL_ENTRY = /[ \t]*<skill>[\s\S]*?<\/skill>\n?/g;

function skillItems(section: string): ContextBreakdownItem[] {
  const skills = [...section.matchAll(SKILL_ENTRY)].flatMap(([entry]) =>
    textItem(/<name>([\s\S]*?)<\/name>/.exec(entry)?.[1]?.trim() || "名前のない Skill", entry.trim()),
  );
  return [...skills, ...textItem("共通の前置き", section.replace(SKILL_ENTRY, ""))];
}

function toolItems(messages: readonly SessionMessage[]): ContextBreakdownItem[] {
  return getCurrentTools(messages as unknown as Transcript)
    .map(({ name, description, parameters }) => ({
      label: name,
      tokens: estimateTextTokens(JSON.stringify({ name, description, parameters })),
      text: `${description}\n\nparameters:\n${JSON.stringify(parameters, null, 2)}`,
    }))
    .sort((a, b) => b.tokens - a.tokens);
}

function tally(entries: ReadonlyArray<readonly [label: string, tokens: number]>): ContextBreakdownItem[] {
  const totals = new Map<string, number>();
  for (const [label, tokens] of entries) totals.set(label, (totals.get(label) ?? 0) + tokens);
  return [...totals].flatMap(([label, tokens]) => (tokens > 0 ? [{ label, tokens }] : []));
}

const CONVERSATION_LABELS: Record<string, string> = {
  user: "あなたの発言",
  assistant: "応答・思考・ツールの呼び出し",
  compactionSummary: "圧縮の要約",
};

function conversationItems(messages: readonly SessionMessage[]): ContextBreakdownItem[] {
  return tally(
    messages.flatMap((message) => {
      if (message.role === "system" || message.role === "toolResult") return [];
      const content = message.content ?? (message as { summary?: unknown }).summary;
      return [[CONVERSATION_LABELS[message.role] ?? "その他", estimateContentTokens(content)] as const];
    }),
  );
}

function toolResultItems(messages: readonly SessionMessage[]): ContextBreakdownItem[] {
  const items = tally(
    messages.flatMap((message) =>
      message.role === "toolResult"
        ? [
            [
              (message as { toolName?: string }).toolName ?? "不明なツール",
              estimateContentTokens(message.content),
            ] as const,
          ]
        : [],
    ),
  ).sort((a, b) => b.tokens - a.tokens);
  const rest = items.slice(MAX_RESULT_TOOLS);
  if (rest.length <= 1) return items;
  return [
    ...items.slice(0, MAX_RESULT_TOOLS),
    { label: `ほか ${rest.length} 個`, tokens: rest.reduce((sum, item) => sum + item.tokens, 0) },
  ];
}

export function projectContextBreakdown(session: PiSessionLike, masker: SecretMasker): ContextBreakdown {
  const { messages } = session;
  const system = getCurrentSystemMessage(messages as unknown as Transcript);
  const sections = system?.sections ?? {};
  const raw: Array<[ContextBreakdownGroup["id"], ContextBreakdownItem[]]> = [
    ["system", systemItems(plainText(system?.content), sections)],
    ["tools", toolItems(messages)],
    ["skills", skillItems(sections.skills ?? "")],
    ["conversation", conversationItems(messages)],
    ["toolResults", toolResultItems(messages)],
  ];
  const counts: Partial<Record<ContextBreakdownGroup["id"], number>> = {
    tools: getCurrentTools(messages as unknown as Transcript).length,
    skills: sections.skills?.match(SKILL_ENTRY)?.length ?? 0,
  };
  const estimated = raw.reduce((sum, [, items]) => sum + items.reduce((total, item) => total + item.tokens, 0), 0);
  const context = contextUsageOf(session);
  const scale = context?.tokens && estimated > 0 ? context.tokens / estimated : 1;
  return {
    ...(context ? { context } : {}),
    groups: raw.map(([id, items]) => {
      const scaled = items.map(({ label, tokens, text }) => ({
        label: masker.mask(label),
        tokens: tokens * scale,
        ...(text === undefined ? {} : { text: masker.mask(text) }),
      }));
      const count = counts[id];
      return {
        id,
        tokens: scaled.reduce((sum, item) => sum + item.tokens, 0),
        ...(count === undefined ? {} : { count }),
        items: scaled,
      };
    }),
  };
}
