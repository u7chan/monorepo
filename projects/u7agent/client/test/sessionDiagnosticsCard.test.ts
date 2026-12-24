// 診断カードの対象ピッカー。候補のグループ・件数・直近 N 件の畳み・スペース絞り込み・
// 別スペースの表示を、react-dom/server の静的描画で固定する (開閉は native popover に任せる)。

import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import type { Space } from "server";
import type { SessionSummary } from "../src/types";
import { SessionDiagnosticsCard } from "../src/components/SessionDiagnosticsCard";

const SPACES: Space[] = [
  { id: "default", name: "既定", createdAt: 0 },
  { id: "dev", name: "開発補助", createdAt: 1 },
];

function summary(overrides: Partial<SessionSummary> & { sessionId: string }): SessionSummary {
  return {
    spaceId: "default",
    title: overrides.sessionId,
    titleSummary: { origin: "auto" },
    agentId: "agent-1",
    agentName: "実装役",
    status: "completed",
    queueDepth: 0,
    notify: false,
    pinned: false,
    canHandoff: true,
    hasRawLog: true,
    messageCount: 1,
    createdAt: 1,
    lastUsedAt: 1,
    serveCommand: null,
    ...overrides,
  };
}

function render({
  sessions,
  target,
  openSessionId = "",
  spaces = SPACES,
  currentSpaceId = "default",
}: {
  sessions: SessionSummary[];
  target: string;
  openSessionId?: string;
  spaces?: Space[];
  currentSpaceId?: string;
}): string {
  return renderToStaticMarkup(
    createElement(SessionDiagnosticsCard, {
      sessions,
      spaces,
      currentSpaceId,
      openSessionId,
      target,
      onSelectTarget: () => {},
      report: null,
      loading: false,
      busy: false,
      result: "",
      failure: null,
      onCopy: () => {},
      onDownloadRaw: () => {},
      onSaveText: () => {},
    }),
  );
}

/** listbox の中だけを抜く (検索・絞り込み・注記が混ざっていないことの確認に使う) */
function listboxOf(html: string): string {
  const start = html.indexOf('role="listbox"');
  return start === -1 ? "" : html.slice(start, html.indexOf("</div></div>", start));
}

test("候補は開いている会話→現在のスペース→他のスペースの順で、見出しに件数を出す", () => {
  const html = render({
    sessions: [
      summary({ sessionId: "open", title: "開いている会話" }),
      summary({ sessionId: "same", title: "同じスペース" }),
      summary({ sessionId: "dev", spaceId: "dev", title: "別スペース", agentName: "調査役" }),
    ],
    openSessionId: "open",
    target: "open",
  });
  const listbox = listboxOf(html);
  const headings = ["このタブで開いている会話", "既定（現在のスペース）\u20031 件", "開発補助\u20031 件"];
  const positions = headings.map((heading) => listbox.indexOf(heading));
  assert.equal(
    positions.every((position) => position >= 0),
    true,
    `見出しが出る: ${headings.join(" / ")}`,
  );
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    "開いている会話 → 現在のスペース → 他のスペース の順に出す",
  );
  assert.equal(listbox.includes("開いている会話"), true, "開いている会話を先頭に出す");
  assert.equal((listbox.match(/role="option"/g) ?? []).length, 3, "3 件をそれぞれ 1 回だけ出す");
});

test("全スペースの一覧は各スペースの直近 6 件に畳み、件数と理由を残す", () => {
  const sessions = [summary({ sessionId: "open", title: "開いている会話" })];
  for (let index = 1; index <= 8; index += 1) {
    sessions.push(summary({ sessionId: `s-${index}`, title: `会話 ${index}` }));
  }
  const html = render({ sessions, openSessionId: "open", target: "open" });
  assert.equal(
    (html.match(/role="option"/g) ?? []).length,
    1 + 6,
    "開いている会話 1 件 + 現在のスペースの直近 6 件だけを出す",
  );
  assert.ok(html.includes("既定（現在のスペース）\u20038 件"), "落とした分を件数で示す");
  assert.ok(html.includes("通常は各スペースの直近 6 件"), "畳んだ理由を注記に出す");
  assert.ok(html.indexOf("通常は各スペースの直近 6 件") > html.indexOf('role="listbox"'), "注記は listbox の外に出す");
});

test("直近 6 件より後ろの対象も、選択中の行として一覧に残す", () => {
  const sessions = [summary({ sessionId: "open", title: "開いている会話" })];
  for (let index = 1; index <= 8; index += 1) {
    sessions.push(summary({ sessionId: `s-${index}`, title: `会話 ${index}` }));
  }
  const html = render({ sessions, openSessionId: "open", target: "s-8" });
  // カードの外枠にも div があるため、popover の開始までをトリガーとして抜く
  const trigger = html.slice(0, html.indexOf('popover="auto"'));
  assert.ok(trigger.includes("会話 8"), "トリガーは対象のタイトルを出す");
  assert.match(html, /role="option"[^>]*aria-selected="true"[^>]*>[\s\S]*?>会話 8</, "畳んだ後も選択中の行を残す");
});

test("別スペースの対象は所属を出し、クライアント状態が付かないことを示す", () => {
  const html = render({
    sessions: [summary({ sessionId: "dev", spaceId: "dev", title: "決済画面の検証" })],
    target: "dev",
  });
  assert.ok(html.includes("開発補助"), "所属スペース名を出す");
  assert.ok(html.includes("の会話です。クライアント状態は付きません"), "クライアント状態が付かない理由を出す");
  assert.equal(html.includes("このタブで開いています"), false, "別スペースを開いている扱いにしない");
});

test("現在のスペースで開いている会話だけにバッジを出す", () => {
  const html = render({
    sessions: [summary({ sessionId: "open", title: "開いている会話" })],
    openSessionId: "open",
    target: "open",
  });
  assert.ok(html.includes("このタブで開いています"), "開いている会話のバッジを出す");
  assert.equal(html.includes("クライアント状態は付きません"), false, "別スペースの説明は出さない");
});

test("スペースの絞り込みは検索欄の下・listbox の外に出し、選択中のスペースを示す", () => {
  const html = render({
    sessions: [summary({ sessionId: "open" }), summary({ sessionId: "dev", spaceId: "dev" })],
    openSessionId: "open",
    target: "open",
  });
  assert.ok(html.includes('aria-label="スペースで絞り込む"'), "絞り込みのグループを出す");
  assert.ok(html.includes("すべて"), "全スペースのチップを出す");
  assert.ok(html.includes("開発補助"), "会話のあるスペースのチップを出す");
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*>\s*すべて/, "既定は「すべて」を選ぶ");
  const filter = html.indexOf('aria-label="スペースで絞り込む"');
  assert.ok(filter < html.indexOf('role="listbox"'), "絞り込みは listbox の外に置く");
});

test("同名・同件数のスペースでも直近 6 件の枠を共有しない", () => {
  const sameSpaces: Space[] = [
    { id: "default", name: "既定", createdAt: 0 },
    { id: "a", name: "同名", createdAt: 1 },
    { id: "b", name: "同名", createdAt: 2 },
  ];
  const sessions = [summary({ sessionId: "open" })];
  for (let index = 1; index <= 7; index += 1) {
    sessions.push(summary({ sessionId: `a-${index}`, spaceId: "a", title: `A ${index}` }));
    sessions.push(summary({ sessionId: `b-${index}`, spaceId: "b", title: `B ${index}` }));
  }
  const html = render({ sessions, target: "open", openSessionId: "open", spaces: sameSpaces });
  assert.equal((html.match(/role="option"/g) ?? []).length, 1 + 6 + 6, "両方のスペースから 6 件ずつ出す");
  assert.equal(
    (html.match(/role="group" aria-label="同名\u20037 件"/g) ?? []).length,
    2,
    "同じ見出しでも 2 グループに分かれる",
  );
  assert.ok(html.includes("A 1") && html.includes("B 1"), "後のスペースの候補も残る");
});
