// ツールのアイコン。どの画面でも同じ対応表を使い、読み上げと名前の文字に影響しない。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { toolCatalog } from "../../server/src/tool-catalog";
import { ToolCallList } from "../src/components/chat/ToolHistory";
import { ToolIcon, hasToolIcon } from "../src/components/ToolIcon";

const catalog = toolCatalog({
  sandboxTools: [],
  imageGeneration: { enabled: true, reason: null },
  contentGeneration: true,
  contentGenerationConfigured: true,
  webSearch: true,
  serve: true,
  askUser: true,
  requestNetworkAccess: true,
  publishStaticContent: true,
  githubPullRequest: true,
  investigate: true,
});
const icon = (name: string) => renderToStaticMarkup(createElement(ToolIcon, { name }));
const svg = (name: string) => icon(name).match(/<svg.*<\/svg>/)?.[0];

test("アプリが扱うすべてのツールに専用のアイコンがある", () => {
  assert.deepEqual(
    catalog.map((tool) => tool.name).filter((name) => !hasToolIcon(name)),
    [],
  );
});

test("GitHub のツールは同じマークで、ほかのツールとは違う", () => {
  const github = catalog.filter((tool) => tool.name.startsWith("github_")).map((tool) => svg(tool.name));
  const others = catalog.filter((tool) => !tool.name.startsWith("github_")).map((tool) => svg(tool.name));
  assert.equal(new Set(github).size, 1);
  assert.equal(new Set(others).size, others.length, "種類の違うツールは見分けられる");
  assert.ok(!others.includes(github[0]));
});

test("対応表に無い名前は共通のアイコンになる", () => {
  for (const name of ["", "constructor", "removed_tool"]) assert.equal(svg(name), svg("unknown"));
  assert.ok(svg("unknown"));
});

test("履歴の行は、読み上げない装飾とツール名の文字を並べる", () => {
  const html = renderToStaticMarkup(
    createElement(ToolCallList, {
      cards: [{ id: "1", name: "github_read", args: "", phase: "done", output: "" }],
      copiedId: "",
      copyFailure: () => undefined,
      singleColumn: true,
      onCopyTool: () => {},
    }),
  );
  assert.match(html, /<span aria-hidden="true" data-tool-icon="github_read"/);
  assert.match(html, />github_read</);
});
