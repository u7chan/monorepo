import assert from "node:assert/strict";
import test from "node:test";
import { markdownImageSources } from "../src/lib/markdown/images";
import { MARKDOWN_MAX_LENGTH } from "../src/lib/markdown/parse";

test("段落・見出し・リスト・引用・表の中の Markdown 画像を集める", () => {
  const text = [
    "![a](generated/a.png)",
    "",
    "## ![b](generated/b.png)",
    "",
    "- item ![c](generated/c.png)",
    "- nested",
    "  - ![d](generated/d.png)",
    "",
    "> ![e](generated/e.png)",
    "> - ![f](generated/f.png)",
    "",
    "| h |",
    "| --- |",
    "| ![g](generated/g.png) |",
  ].join("\n");
  assert.deepEqual(markdownImageSources(text).sort(), [
    "generated/a.png",
    "generated/b.png",
    "generated/c.png",
    "generated/d.png",
    "generated/e.png",
    "generated/f.png",
    "generated/g.png",
  ]);
});

test("コードブロックとインラインコードの中は Markdown 画像として扱わない", () => {
  const fenced = "\x60\x60\x60md\n![a](generated/a.png)\n\x60\x60\x60";
  assert.deepEqual(markdownImageSources(fenced), []);
  assert.deepEqual(markdownImageSources("inline \x60![a](generated/a.png)\x60 code"), []);
});

test("同じ src は 1 つにまとめ、Markdown 画像以外の img は対象外にする", () => {
  const text = '![a](generated/a.png) ![a2](generated/a.png) <img src="generated/b.png" alt="b">';
  assert.deepEqual(markdownImageSources(text), ["generated/a.png"]);
});

test("描画しない長さの本文では Markdown 画像を集めない", () => {
  const text = "a".repeat(MARKDOWN_MAX_LENGTH) + "![a](generated/a.png)";
  assert.deepEqual(markdownImageSources(text), []);
});

test("同じ本文の解析結果をキャッシュし、呼び出し側の変更でキャッシュを壊さない", () => {
  const text = "![b](generated/b.png) ![a](generated/a.png)";
  markdownImageSources(text).sort();
  assert.deepEqual(markdownImageSources(text), ["generated/b.png", "generated/a.png"]);
});
