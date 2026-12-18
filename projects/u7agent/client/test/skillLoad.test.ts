// スキル読み込みバッジの整形・状態・ライブ / 履歴 / resync の統合と、ツール履歴からの除外の回帰テスト。
// バッジの表記は pi ネイティブの formatReadLineRange() に合わせる (offset 省略は 1 行目、
// limit 省略は最終行まで)。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SkillLoadList } from "../src/components/chat/SkillLoadList";
import { initialChatState } from "../src/lib/chatState";
import { chatRenderItems } from "../src/lib/chatItems";
import type { Bubble, ToolCard } from "../src/lib/chatTypes";
import { historyToBubbles } from "../src/hooks/chatHistoryReducer";
import { chatReducer } from "../src/hooks/chatReducer";
import { toolHistoryCopyText } from "../src/lib/copy-content";
import {
  formatReadLineRange,
  nonSkillToolCards,
  skillBadgesOf,
  skillLoadSummary,
  type SkillBadge,
} from "../src/lib/skillLoad";
import { abbreviatedToolSummary, historyPreview } from "../src/lib/toolSummary";
import type { SessionPayload, SkillLoad, ToolCall } from "../src/types";

const LOAD: SkillLoad = { id: "call-1", name: "gh", path: "/work/.agents/skills/gh/SKILL.md", offset: 5, limit: 3 };

function card(overrides: Partial<ToolCard> = {}): ToolCard {
  return { id: "call-1", name: "read", args: ".agents/skills/gh/SKILL.md", phase: "done", output: "", ...overrides };
}

function skillCard(overrides: Partial<ToolCard> = {}): ToolCard {
  return card({ skill: LOAD, ...overrides });
}

/** 全バブル分を 1 本に集める (二重表示の検出は件数で見る) */
function allBadges(bubbles: readonly Bubble[]): SkillBadge[] {
  return [...skillBadgesOf(bubbles).values()].flat();
}

function payload(
  messages: SessionPayload["messages"],
  run: SessionPayload["run"] = null,
  status: SessionPayload["status"] = "completed",
): SessionPayload {
  return {
    sessionId: "s-1",
    piSessionId: "pi-s-1",
    cwd: "",
    eventGeneration: "gen-1",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    notify: false,
    networkAccess: { mode: "allow", approved: false },
    status,
    title: "",
    createdAt: 1,
    lastUsedAt: 1,
    serverNow: 1,
    queueDepth: 0,
    pinned: false,
    lastSeq: 3,
    run,
    messages,
    compactions: [],
  };
}

test("[skill] バッジの行範囲は pi の formatReadLineRange() と同じ表記になる", () => {
  assert.equal(formatReadLineRange(), "");
  assert.equal(formatReadLineRange(5), ":5");
  assert.equal(formatReadLineRange(undefined, 10), ":1-10");
  assert.equal(formatReadLineRange(5, 10), ":5-14");
  assert.equal(skillLoadSummary({ name: "gh" }), "[skill] gh");
  assert.equal(skillLoadSummary(LOAD), "[skill] gh:5-7");
});

test("ツール履歴の件数・サマリー・コピー本文にスキル読み込みは入らない", () => {
  const cards = [card({ id: "call-2", name: "bash", args: "ls -la" }), skillCard()];
  const tools = nonSkillToolCards(cards);

  assert.deepEqual(
    tools.map((tool) => tool.id),
    ["call-2"],
    "スキル読み込みのカードを外す",
  );
  assert.equal(abbreviatedToolSummary(tools[0]), "bash — ls -la");
  assert.equal(historyPreview(tools), "bash — ls -la");
  // #N は UI の行番号と一致し続ける (両方とも nonSkillToolCards() を通した列から作る)
  assert.equal(toolHistoryCopyText(tools), "#1 tool: bash\nargs: ls -la");
  assert.deepEqual(nonSkillToolCards([skillCard()]), [], "スキルしか無いバブルはツール履歴を持たない");
  // スキル以外のサマリーは従来どおり
  assert.equal(historyPreview([card({ id: "a", name: "bash" }), card({ id: "b", name: "grep" })]), "bash / grep");
});

test("ライブ: toolStart の skill はバッジになり、toolEnd で成功 / 失敗が確定する", () => {
  const started = chatReducer(initialChatState, {
    type: "toolStart",
    startedAt: 1,
    id: LOAD.id,
    name: "read",
    args: LOAD.path,
    skill: LOAD,
    at: 1,
  });
  const running = allBadges(started.bubbles);
  assert.equal(running.length, 1);
  assert.equal(running[0].state, "running", "実行中は成功 / 失敗のどちらでもない");
  assert.equal(running[0].reason, undefined);

  const failed = chatReducer(started, {
    type: "toolEnd",
    id: LOAD.id,
    isError: true,
    output: "ENOENT: no such file or directory, open '/work/secret/SKILL.md'\n  at read (line 2)",
  });
  const failedBadges = allBadges(failed.bubbles);
  assert.equal(failedBadges.length, 1, "同じ呼び出しが二重にならない");
  assert.equal(failedBadges[0].state, "failed");
  assert.equal(
    failedBadges[0].reason,
    "ENOENT: no such file or directory, open '/work/secret/SKILL.md'",
    "理由は先頭の非空行だけ",
  );

  const done = chatReducer(started, { type: "toolEnd", id: LOAD.id, isError: false, output: "# gh" });
  assert.equal(allBadges(done.bubbles)[0].state, "done");
});

test("履歴: skillLoads はそのバブルにバッジとして出る (カードが無くても)", () => {
  const { bubbles } = historyToBubbles(1, [
    { role: "user", text: "読んで" },
    {
      role: "assistant",
      text: "読みました",
      skillLoads: [LOAD, { ...LOAD, id: "call-2", name: "secret", isError: true }],
    },
  ]);

  const badges = skillBadgesOf(bubbles);
  assert.deepEqual(badges.get(1), [], "user バブルには出さない");
  assert.equal(badges.get(2)?.length, 2);
  assert.equal(badges.get(2)?.[0].state, "done", "isError 省略はロード扱い");
  assert.equal(badges.get(2)?.[1].state, "failed");
  assert.equal(badges.get(2)?.[1].reason, undefined, "履歴だけの失敗は理由を持たない (表示側が「読み込み失敗」を出す)");
});

test("resync: 情報源が別バブルに分かれても同じ toolCallId は 1 回だけ出る", () => {
  // 履歴側 (bubble 2) は完了済み、カード側 (bubble 3) は実行中のまま resync された状態を作る
  const toolCall: ToolCall = {
    id: LOAD.id,
    name: "read",
    args: LOAD.path,
    isError: false,
    done: true,
    output: "",
    skill: LOAD,
  };
  const liveCall: ToolCall = {
    id: "call-9",
    name: "read",
    args: "/work/live/SKILL.md",
    isError: false,
    done: false,
    output: "",
    skill: { id: "call-9", name: "live", path: "/work/live/SKILL.md" },
  };
  const bashCall: ToolCall = {
    id: "call-bash",
    name: "bash",
    args: "$ ls -la",
    isError: false,
    done: true,
    output: "file list",
  };
  const resynced = chatReducer(initialChatState, {
    type: "resync",
    payload: payload(
      [
        { role: "user", text: "読んで" },
        { role: "assistant", text: "読みました", skillLoads: [LOAD] },
        { role: "assistant", text: "続けます" },
      ],
      {
        id: "run-1",
        status: "running",
        startedAt: 1,
        endedAt: 2,
        prompt: "読んで",
        toolCalls: [toolCall, liveCall, bashCall],
        totalRetryCount: 0,
      },
      "running",
    ),
  });

  const badges = skillBadgesOf(resynced.bubbles);
  assert.equal(badges.get(2)?.length, 1, "履歴にある分は履歴側のバブルが表示位置");
  assert.equal(badges.get(2)?.[0].load.id, LOAD.id);
  assert.deepEqual(
    badges.get(3)?.map((badge) => badge.load.id),
    ["call-9"],
    "履歴に無いライブ分だけをカードのあるバブルへ出す",
  );
  assert.equal(badges.get(3)?.[0].state, "running");
  assert.equal(allBadges(resynced.bubbles).length, 2, "同じ呼び出しがカードと履歴で二重にならない");
  assert.deepEqual(resynced.bubbles[1]?.tools, [], "履歴のスキル読み込みは ChatMessage.tools に載らない");
  const visibleTools = nonSkillToolCards(resynced.bubbles[2]?.tools ?? []);
  assert.deepEqual(
    visibleTools.map((card) => card.id),
    ["call-bash"],
  );
  assert.equal(abbreviatedToolSummary(visibleTools[0]), "bash — $ ls -la");
  assert.equal(historyPreview(visibleTools), "bash — $ ls -la");
  assert.equal(toolHistoryCopyText(visibleTools), "#1 tool: bash\nargs: $ ls -la\noutput:\nfile list");

  const ended = chatReducer(resynced, { type: "runEnd", durationMs: 1_000, status: "completed", queueDepth: 0 });
  assert.equal(allBadges(ended.bubbles).length, 2, "runEnd でカードが残っても履歴側と重複しない");
});

test("resync: 履歴へ繰り上げ済みの skillLoad は元の応答が無くても空のアシスタントバブルを作らない", () => {
  // What: 実行中の会話を開き直すと run.toolCalls が skill read の元 assistantId を保ったまま戻る。
  // その応答バブルは履歴に無く、load は後の本文 item にバッジとして出ているため、host を足さない
  const resynced = chatReducer(initialChatState, {
    type: "resync",
    payload: payload(
      [
        { role: "user", text: "読んで" },
        { role: "assistant", text: "読みました", assistantId: "run-1:2", skillLoads: [LOAD] },
      ],
      {
        id: "run-1",
        status: "running",
        startedAt: 1,
        endedAt: 2,
        prompt: "読んで",
        toolCalls: [
          {
            id: LOAD.id,
            assistantId: "run-1:1",
            name: "read",
            args: LOAD.path,
            isError: false,
            done: true,
            output: "",
            skill: LOAD,
          },
        ],
        totalRetryCount: 0,
      },
      "running",
    ),
  });

  assert.equal(resynced.bubbles.length, 2, "skillLoads の元になる空の host を作らない");
  assert.equal(allBadges(resynced.bubbles).length, 1, "履歴側のバッジだけを 1 件残す");
  const items = chatRenderItems({
    bubbles: resynced.bubbles,
    markers: [],
    compactions: [],
    activeContextStartId: null,
    liveTurn: true,
  });
  assert.equal(
    items.filter((item) => item.kind === "message").length,
    2,
    "アバターと名前だけの assistant 要素を出さない",
  );
});

test("resyncHistory: resync の後に届いた履歴の skillLoads と重複する skill カードは host ごと落とす", () => {
  // What: resync 時点の履歴に skillLoads が無く host ができても、後から届いた履歴が
  // 同じ呼び出しをバッジとして持つなら、live のカードと空のアシスタント要素を残さない
  const historyItem = (withSkill: boolean) => ({
    kind: "message" as const,
    id: "a1",
    context: "active" as const,
    role: "assistant" as const,
    text: "読みました。",
    assistantId: "run-1:2",
    ...(withSkill ? { skillLoads: [LOAD] } : {}),
  });
  const page = (withSkill: boolean) => ({
    sessionId: "s-1",
    items: [
      { kind: "message" as const, id: "u1", context: "active" as const, role: "user" as const, text: "読んで" },
      historyItem(withSkill),
    ],
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
    activeContextStartId: null,
    messageCount: 2,
    summarizedMessageCount: 0,
  });
  const runningPayload = payload(
    [
      { role: "user", text: "読んで" },
      { role: "assistant", text: "読みました。", assistantId: "run-1:2" },
    ],
    {
      id: "run-1",
      status: "running",
      startedAt: 1,
      endedAt: 2,
      prompt: "読んで",
      toolCalls: [
        {
          id: LOAD.id,
          assistantId: "run-1:1",
          name: "read",
          args: LOAD.path,
          isError: false,
          done: true,
          output: "",
          skill: LOAD,
        },
      ],
      totalRetryCount: 0,
    },
    "running",
  );

  const withHistory = chatReducer(initialChatState, { type: "resyncHistory", page: page(false) });
  const resynced = chatReducer(withHistory, { type: "resync", payload: runningPayload });
  const merged = chatReducer(resynced, { type: "resyncHistory", page: page(true) });

  assert.equal(merged.bubbles.length, 2, "履歴の skillLoads と重複する host を残さない");
  assert.equal(allBadges(merged.bubbles).length, 1, "履歴側のバッジだけを 1 件残す");
  const items = chatRenderItems({
    bubbles: merged.bubbles,
    markers: [],
    compactions: [],
    activeContextStartId: null,
    liveTurn: true,
  });
  assert.equal(
    items.filter((item) => item.kind === "message").length,
    2,
    "アバターと名前だけの assistant 要素を出さない",
  );
});

/* ===== 描画 (react-dom/server) ===== */

function renderBadges(badges: SkillBadge[]): string {
  return renderToStaticMarkup(createElement(SkillLoadList, { badges, singleColumn: false }));
}

/** 履歴 1 件だけのバブルからバッジを作る (ライブ分はカードを渡す) */
function badgesOf(loads: SkillLoad[], cards: ToolCard[] = []): SkillBadge[] {
  return allBadges([{ id: 1, role: "assistant", text: "", tools: cards, skillLoads: loads }]);
}

test("描画: バッジは名前と行範囲を出し、展開にパスと行範囲・失敗理由を入れる", () => {
  const done = renderBadges(badgesOf([LOAD]));
  assert.ok(done.includes("[skill] gh:5-7"));
  assert.ok(done.includes(LOAD.path));
  assert.ok(done.includes(">5-7<"), "行範囲は : を除いて出す");
  assert.ok(!done.includes("読み込み失敗"));

  const failed = renderBadges(
    badgesOf(
      [],
      [skillCard({ phase: "failed", output: "ENOENT: no such file or directory, open /work/secret/SKILL.md" })],
    ),
  );
  assert.ok(failed.includes("[skill] gh:5-7"), "失敗しても名前は常に出す");
  assert.ok(failed.includes("失敗理由"));
  assert.ok(failed.includes("ENOENT: no such file or directory, open /work/secret/SKILL.md"));

  // 履歴だけの失敗は理由を持たない (DTO に理由が無い) ため、理由欄のフォールバックを固定する。
  // 素の "読み込み失敗" は summary の title にも現れるので、展開欄の要素 (>...<) で見る
  const historyFailed = renderBadges(badgesOf([{ ...LOAD, isError: true }]));
  assert.ok(historyFailed.includes(">失敗理由<"), "履歴の失敗でも理由の欄を出す");
  assert.ok(historyFailed.includes(">読み込み失敗<"), "理由が無ければ「読み込み失敗」と出す");

  const running = renderBadges(badgesOf([], [skillCard({ phase: "running" })]));
  assert.ok(running.includes("読み込み中…"));

  assert.equal(renderBadges([]), "", "0 件なら何も出さない");
});

test("描画: 4 件以上は 3 件 + N に畳み、+N の中に残りを入れる", () => {
  const loads = Array.from({ length: 4 }, (_, index) => ({ ...LOAD, id: `call-${index + 1}`, name: `s${index + 1}` }));
  assert.ok(!renderBadges(badgesOf(loads.slice(0, 3))).includes("+1</span>"), "3 件までは畳まない");

  const html = renderBadges(badgesOf(loads));
  const foldAt = html.indexOf("+1</span>");
  assert.ok(foldAt > 0, "+1 が出ていない");
  assert.deepEqual(
    html.slice(0, foldAt).match(/\[skill\] s\d/g) ?? [],
    ["[skill] s1", "[skill] s2", "[skill] s3"],
    "表には 3 件だけ並べる",
  );
  assert.ok(html.indexOf("[skill] s4") > foldAt, "4 件目は +1 の中に入れる");
});

/* ===== MessageView (スキルしかないバブルでツール履歴を出さない) ===== */

// MessageView は api/http.ts (location.origin を読む) を辿るため、node では最小の shim を置いてから読み込む
globalThis.location ??= { origin: "http://localhost" } as Location;
const { MessageView } = await import("../src/components/chat/MessageView");

function renderMessage(bubble: Bubble): string {
  return renderToStaticMarkup(
    createElement(MessageView, {
      bubble,
      skillBadges: skillBadgesOf([bubble]).get(bubble.id) ?? [],
      copied: false,
      singleColumn: false,
      rootCwd: "",
      onCopy: () => {},
      copiedId: "",
      copyFailure: () => undefined,
      onCopyTool: () => {},
      copiedAll: false,
      onCopyAll: () => {},
    }),
  );
}

test("描画: スキルしかないバブルはツール履歴ブロックを出さない", () => {
  const html = renderMessage({
    id: 1,
    role: "assistant",
    text: "読みました",
    tools: [skillCard()],
    skillLoads: [],
  });
  assert.ok(!html.includes("ツール履歴"), "ツール履歴が出ている");
  assert.ok(html.includes("[skill] gh:5-7"));
});

test("描画: ツール履歴の件数とサマリーにスキル読み込みは数えない", () => {
  const html = renderMessage({
    id: 1,
    role: "assistant",
    text: "やりました",
    tools: [skillCard(), card({ id: "call-2", name: "bash", args: "ls -la" })],
    skillLoads: [],
  });
  assert.ok(html.includes("ツール履歴"));
  assert.ok(html.includes(">1件<"), "スキル込みの 2 件になっている");
  assert.ok(html.includes("bash — ls -la"));
  assert.equal(html.match(/\[skill\] gh:5-7/g)?.length, 1, "バッジとツール履歴サマリーで二重に出ている");
});
