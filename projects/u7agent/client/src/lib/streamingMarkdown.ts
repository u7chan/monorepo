/** ストリーミング中の Markdown 表示を更新する間隔 (ms)。確定時は待たずに全文を反映する */
export const STREAMING_MARKDOWN_THROTTLE_MS = 80;

export type StreamingMarkdownPlan =
  | { type: "keep" }
  | { type: "show" }
  | { type: "cancel" }
  | { type: "schedule"; delayMs: number };

/**
 * ストリーミング中の Markdown に次に何をするかを決める。先頭と間隔を空けた更新は即時、
 * 間隔内の連続更新は末尾で 1 回だけ反映し、確定時は残りの待ちを捨てて全文を出す。
 */
export function streamingMarkdownPlan(input: {
  text: string;
  shown: string;
  streaming: boolean;
  pending: boolean;
  lastShownAt: number;
  now: number;
}): StreamingMarkdownPlan {
  const { text, shown, streaming, pending, lastShownAt, now } = input;
  if (text === shown) return pending ? { type: "cancel" } : { type: "keep" };
  if (!streaming) return { type: "show" };
  if (shown === "" || lastShownAt === 0) return { type: "show" };
  if (pending) return { type: "keep" };
  const wait = STREAMING_MARKDOWN_THROTTLE_MS - Math.max(0, now - lastShownAt);
  return wait <= 0 ? { type: "show" } : { type: "schedule", delayMs: wait };
}
