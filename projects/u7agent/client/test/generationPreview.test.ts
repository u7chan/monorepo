// 生成物のプレビュー（画像の <img> と音声の <audio controls>）の検証。DOM 基盤が無いため
// react-dom/server の静的描画で固定する（音声プレビューの前例 client/test/filePreviewStorageMode.test.ts と同じ手法）。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import type { Bubble, ToolCard } from "../src/lib/chatTypes";
import { generationPreviewsOf, type GenerationBadge } from "../src/lib/generationInfo";

// api/http.ts (location.origin を読む) を辿るため、node では最小の shim を置いてから読み込む
globalThis.location ??= { origin: "http://localhost:3000", hostname: "localhost" } as Location;
const { fileRawUrl } = await import("../src/api/files");
const { GenerationPreviewList } = await import("../src/components/chat/GenerationPreviewList");
// MessageView は AttachedFiles 経由で api/http.ts を辿る
const { MessageView } = await import("../src/components/chat/MessageView");
const { MarkdownImageProvider } = await import("../src/components/markdown/MarkdownImageRefs");

const ROOT_CWD = "/work";
const CWD = "projects/u7agent";
const VERSION = 7;
const rawUrl = (path: string): string => fileRawUrl(path, VERSION);

const IMAGE_OUTPUT =
  "モデル: openai/gpt-image-2\n画像を生成して保存しました: generated/cat.png\n" +
  "本文に示すときは Markdown 画像で示してください。";

const SPEECH_OUTPUT =
  "モデル: google/gemini-3.8-flash-tts\nボイス: Kore\n" +
  "音声を生成して保存しました: generated/intro.mp3\n" +
  "本文に示すときは、このパス (generated/intro.mp3) を示してください。";

const BGM_OUTPUT = "モデル: google/lyria-3-clip-preview\nBGMを生成して保存しました: generated/theme.mp3\n形式: MP3\n";

function card(overrides: Partial<ToolCard> = {}): ToolCard {
  return { id: "call-1", name: "generate_image", args: "{}", phase: "done", output: IMAGE_OUTPUT, ...overrides };
}

/** 開始タグを属性の並びに依存しないよう、タグ単位で取り出す */
function tags(html: string, name: "audio" | "img"): string[] {
  const pattern = name === "audio" ? /<audio\b[^>]*>/g : /<img\b[^>]*>/g;
  return [...html.matchAll(pattern)].map((match) => match[0]);
}

/** タグの src を URL として読む (React は属性の & を &amp; へ写す) */
function srcOf(tag: string): URL {
  const value = tag.match(/src="([^"]+)"/)?.[1];
  assert.ok(value, "src が無い");
  return new URL(value.replace(/&amp;/g, "&"));
}

function previewsAt(
  cards: ToolCard[],
  { text = "", rootCwd = ROOT_CWD, cwd = CWD }: { text?: string; rootCwd?: string; cwd?: string } = {},
): GenerationBadge[] {
  const bubbles: Bubble[] = [{ id: 1, role: "assistant", text, tools: cards, skillLoads: [] }];
  return generationPreviewsOf(bubbles, { rootCwd, cwd }).get(1) ?? [];
}

function renderPreviews(cards: ToolCard[], options: { text?: string; rootCwd?: string; cwd?: string } = {}): string {
  return renderToStaticMarkup(
    createElement(GenerationPreviewList, {
      previews: previewsAt(cards, options),
      rootCwd: options.rootCwd ?? ROOT_CWD,
      cwd: options.cwd ?? CWD,
      rawUrl,
      singleColumn: false,
    }),
  );
}

function renderMessage(bubble: Bubble, overrides: Record<string, unknown> = {}): string {
  // App は MarkdownImageProvider で ChatArea ごと包む (画像の src 解決は MessageView の外から来る)
  return renderToStaticMarkup(
    createElement(MarkdownImageProvider, {
      rootCwd: ROOT_CWD,
      cwd: CWD,
      rawUrl,
      children: createElement(MessageView, {
        bubble,
        skillBadges: [],
        copied: false,
        singleColumn: false,
        rootCwd: ROOT_CWD,
        cwd: CWD,
        rawUrl,
        previews: previewsAt(bubble.tools, { text: bubble.text }),
        onCopy: () => {},
        copiedId: "",
        copyFailure: () => undefined,
        onCopyTool: () => {},
        copiedAll: false,
        onCopyAll: () => {},
        ...overrides,
      }),
    }),
  );
}

test("生成画像は raw URL の <img> でプレビューし、cwd 相対を root 相対へ解決する", () => {
  const html = renderPreviews([card()]);
  const [tag] = tags(html, "img");
  assert.ok(tag, "img 要素が無い");
  assert.ok(tag.includes('alt="生成した画像"'), "alt が無い");
  const src = srcOf(tag);
  assert.equal(src.pathname, "/api/files/raw");
  assert.equal(src.searchParams.get("path"), "projects/u7agent/generated/cat.png", "解決したパスが違う");
  assert.equal(src.searchParams.get("v"), String(VERSION), "版が付いていない");
  assert.ok(html.includes('<button type="button"'), "拡大表示の button で包まれていない");
  assert.ok(html.includes(">openai/gpt-image-2<"), "キャプションのモデルが無い");
  assert.ok(html.includes(">generated/cat.png<"), "キャプションの保存パスが無い");
});

test("生成音声は raw URL の <audio controls> で再生し、cwd 相対を root 相対へ解決する", () => {
  const html = renderPreviews([card({ name: "generate_speech", output: SPEECH_OUTPUT })]);
  const [tag] = tags(html, "audio");
  assert.ok(tag, "audio 要素が無い");
  assert.ok(tag.includes("controls"), "controls が無い");
  assert.ok(
    tag.includes('aria-label="' + CWD + '/generated/intro.mp3 のプレビュー"'),
    "解決後のパスで操作名を出していない",
  );
  const src = srcOf(tag);
  assert.equal(src.pathname, "/api/files/raw");
  assert.equal(src.searchParams.get("path"), "projects/u7agent/generated/intro.mp3", "解決したパスが違う");
  assert.equal(src.searchParams.get("v"), String(VERSION), "版が付いていない");
});

test("画像と音声が混在するターンは呼び出し順に並べ、それぞれ <img> と <audio> で出す", () => {
  const html = renderPreviews([
    card({ id: "s1", name: "generate_speech", output: SPEECH_OUTPUT }),
    card({ id: "i1" }),
    card({ id: "b1", name: "generate_bgm", output: BGM_OUTPUT }),
  ]);
  const order = [...html.matchAll(/<(img|audio)\b/g)].map((match) => match[1]);
  assert.deepEqual(order, ["audio", "img", "audio"]);
  assert.deepEqual(
    tags(html, "img").map((tag) => srcOf(tag).searchParams.get("path")),
    ["projects/u7agent/generated/cat.png"],
  );
  assert.deepEqual(
    tags(html, "audio").map((tag) => srcOf(tag).searchParams.get("path")),
    ["projects/u7agent/generated/intro.mp3", "projects/u7agent/generated/theme.mp3"],
  );
});

test("rootCwd 前置きの絶対パスは cwd 相対へ畳んでから解決する", () => {
  const absolute = ROOT_CWD + "/" + CWD + "/generated/cat.png";
  const output = IMAGE_OUTPUT.replace(
    "画像を生成して保存しました: generated/cat.png",
    "画像を生成して保存しました: " + absolute,
  );
  const src = srcOf(tags(renderPreviews([card({ output })]), "img")[0]);
  assert.equal(src.searchParams.get("path"), "projects/u7agent/generated/cat.png");
});

test("cwd や rootCwd が未取得なら解決せずに出さない", () => {
  assert.equal(renderPreviews([card()], { cwd: "" }), "", "cwd 未取得で出している");
  assert.equal(renderPreviews([card()], { rootCwd: "" }), "", "rootCwd 未取得で出している");
  const preview: GenerationBadge = {
    key: "i1",
    info: { kind: "image", model: "openai/gpt-image-2", path: "generated/cat.png" },
  };
  const list = (rootCwd: string): string =>
    renderToStaticMarkup(
      createElement(GenerationPreviewList, { previews: [preview], rootCwd, cwd: CWD, rawUrl, singleColumn: false }),
    );
  assert.equal(list(""), "", "コンポーネント側で rootCwd 未取得を拒否していない");
  assert.ok(list(ROOT_CWD).includes("<img"), "rootCwd があれば出す");
});

test("生成物以外とパスが読めないカードでは出さない", () => {
  assert.equal(renderPreviews([]), "");
  assert.equal(renderPreviews([card({ name: "bash", output: IMAGE_OUTPUT })]), "", "生成以外のツールに出している");
  assert.equal(
    renderPreviews([card({ output: "モデル: openai/gpt-image-2\nこの行が続きます" })]),
    "",
    "パスが読めないカードに出している",
  );
  assert.equal(
    renderPreviews([card({ phase: "failed", output: "画像生成が混雑しています（レート制限またはプロバイダー障害）" })]),
    "",
    "失敗したカードに出している",
  );
});

test("本文に同じ画像が Markdown 画像として書かれている場合、画像プレビューを出さない", () => {
  for (const text of [
    "![cat](generated/cat.png)",
    "![cat](./generated/cat.png)",
    "## ![cat](generated/cat.png)",
    "- ![cat](generated/cat.png)",
    "> ![cat](generated/cat.png)",
    "| a |\n| --- |\n| ![cat](generated/cat.png) |",
  ]) {
    assert.deepEqual(previewsAt([card()], { text }), [], "本文の画像と重複している: " + text);
  }
  const fenced = "\x60\x60\x60md\n![cat](generated/cat.png)\n\x60\x60\x60";
  assert.equal(
    previewsAt([card()], { text: fenced }).length,
    1,
    "コードブロック内の画像記法を本文の画像として扱っている",
  );
  assert.equal(
    previewsAt([card()], { text: "![dog](generated/dog.png)" }).length,
    1,
    "別の画像で画像プレビューを消している",
  );
  assert.equal(
    previewsAt([card({ name: "generate_speech", output: SPEECH_OUTPUT })], { text: "![cat](generated/cat.png)" })
      .length,
    1,
    "本文の画像で音声のプレビューを消している",
  );
});

test("本文の画像は同じターンの別バブルにあっても画像プレビューを外し、前のターンには影響しない", () => {
  const user: Bubble = { id: 1, role: "user", text: "", tools: [], skillLoads: [] };
  const cardBubble: Bubble = { id: 2, role: "assistant", text: "", tools: [card()], skillLoads: [] };
  const bodyBubble: Bubble = {
    id: 3,
    role: "assistant",
    text: "![cat](generated/cat.png)",
    tools: [],
    skillLoads: [],
  };
  assert.equal(
    generationPreviewsOf([user, cardBubble, bodyBubble], { rootCwd: ROOT_CWD, cwd: CWD }).get(2)?.length,
    0,
    "同じターンの別バブルの本文画像と重複している",
  );
  const nextUser: Bubble = { id: 4, role: "user", text: "", tools: [], skillLoads: [] };
  const nextCard: Bubble = { id: 5, role: "assistant", text: "", tools: [card()], skillLoads: [] };
  assert.equal(
    generationPreviewsOf([user, cardBubble, bodyBubble, nextUser, nextCard], { rootCwd: ROOT_CWD, cwd: CWD }).get(5)
      ?.length,
    1,
    "前のターンの本文画像で画像プレビューを消している",
  );
});

test("同じファイル名の別画像を本文に書いても、生成画像のプレビューは残す", () => {
  assert.equal(
    previewsAt([card()], { text: "![copy](images/cat.png)" }).length,
    1,
    "別ディレクトリの同じファイル名で生成画像のプレビューを消している",
  );
});

test("描画: MessageView は本文の直後（メタ行の前）に生成物プレビューを出す", () => {
  const bubble: Bubble = {
    id: 1,
    role: "assistant",
    text: "できたよ",
    at: Date.parse("2026-01-01T00:00:00Z"),
    tools: [card()],
    skillLoads: [],
  };
  const html = renderMessage(bubble);
  const imgAt = html.indexOf("<img");
  assert.ok(imgAt > 0, "画像プレビューが出ていない");
  assert.ok(html.indexOf("できたよ") < imgAt, "本文より前に出ている");
  assert.ok(imgAt < html.indexOf("<time"), "メタ行より後ろに出ている");
  assert.equal(html.includes("<audio"), false, "画像のターンに audio を出している");
  assert.equal(renderMessage(bubble, { previews: undefined }).includes("<img"), false, "previews 未指定で出している");
  assert.equal(renderMessage(bubble, { cwd: "" }).includes("<img"), false, "cwd 未取得で出している");
  assert.equal(renderMessage(bubble, { rawUrl: undefined }).includes("<img"), false, "rawUrl 未指定で出している");
});

test("描画: 本文に Markdown 画像があるターンでは本文の画像だけを出し、プレビューを二重にしない", () => {
  const bubble: Bubble = {
    id: 1,
    role: "assistant",
    text: "![cat](generated/cat.png)",
    at: Date.parse("2026-01-01T00:00:00Z"),
    tools: [card()],
    skillLoads: [],
  };
  const html = renderMessage(bubble);
  assert.equal(tags(html, "img").length, 1, "本文の画像とプレビューが二重に出ている");
  assert.equal(srcOf(tags(html, "img")[0]).searchParams.get("path"), "projects/u7agent/generated/cat.png");
});
