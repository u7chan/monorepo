import { parseInline } from "./inline";
import { MARKDOWN_MAX_LENGTH, parseMarkdown } from "./parse";
import type { MdBlock, MdInline } from "./types";

const IMAGE_SOURCE_CACHE_MAX = 64;
const imageSourceCache = new Map<string, string[]>();

/** 本文に表示される Markdown 画像の src を、描画と同じ範囲（見出し・リスト・引用・表を含む）で集める。 */
export function markdownImageSources(text: string): string[] {
  // 画像記法が無い本文と、Markdown として描画しない長さの本文は解析しない
  if (!text.includes("![") || text.length > MARKDOWN_MAX_LENGTH) return [];
  const cached = imageSourceCache.get(text);
  if (cached !== undefined) {
    imageSourceCache.delete(text);
    imageSourceCache.set(text, cached);
    return [...cached];
  }
  const sources = new Set<string>();
  visitBlocks(parseMarkdown(text), sources);
  const result = [...sources];
  if (imageSourceCache.size >= IMAGE_SOURCE_CACHE_MAX) {
    const oldest = imageSourceCache.keys().next().value;
    if (oldest !== undefined) imageSourceCache.delete(oldest);
  }
  imageSourceCache.set(text, result);
  return [...result];
}

function visitBlocks(blocks: readonly MdBlock[], sources: Set<string>): void {
  for (const block of blocks) {
    switch (block.kind) {
      case "heading":
      case "paragraph":
        visitInline(parseInline(block.source), sources);
        break;
      case "quote":
        visitBlocks(parseMarkdown(block.source), sources);
        break;
      case "list":
        for (const item of block.items) visitBlocks(parseMarkdown(item.source), sources);
        break;
      case "table":
        for (const cell of [...block.header, ...block.rows.flat()]) visitInline(parseInline(cell), sources);
        break;
      case "code":
      case "math":
      case "hr":
        break;
    }
  }
}

function visitInline(nodes: readonly MdInline[], sources: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === "image") {
      sources.add(node.src);
    } else if (node.kind === "strong" || node.kind === "em" || node.kind === "del" || node.kind === "link") {
      visitInline(node.children, sources);
    }
  }
}
