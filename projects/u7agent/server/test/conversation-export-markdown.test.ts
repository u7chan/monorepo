// 会話の Markdown / meta.json 投影。SDK を起動せず、保存済みの entry 列だけから組み立てる。
// 検証するのは「何が出力に載るか」(ブランチ・除外・要約・添付リンク・マスク・縮退) で、体裁の細部は固定しない。

import assert from "node:assert/strict";
import test from "node:test";
import { currentBranch, renderConversationExport } from "../src/conversations/export-markdown";
import { createSecretMasker } from "../src/redact";
import type { SessionEntryLike, SessionMeta } from "../src/session-store";

const SECRET = "sk-live-0123456789abcdef";

function meta(overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    version: 1,
    id: "abc0123456",
    title: "テスト会話",
    createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    lastUsedAt: Date.UTC(2026, 0, 2, 4, 4, 5),
    messageCount: 2,
    agentId: "default",
    agent: { id: "default", name: "既定", description: "", toolNames: [] } as unknown as SessionMeta["agent"],
    promptSnapshot: { agent: "snapshot" },
    ...overrides,
  };
}

function user(id: string, parentId: string | null, text: string): SessionEntryLike {
  return { type: "message", id, parentId, timestamp: "t", message: { role: "user", content: text, timestamp: 1 } };
}

function assistant(id: string, parentId: string | null, content: unknown[]): SessionEntryLike {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "t",
    message: { role: "assistant", content, provider: "p", model: "m", timestamp: 2 },
  };
}

function toolResult(id: string, parentId: string | null, toolCallId: string, text: string): SessionEntryLike {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "t",
    message: { role: "toolResult", toolCallId, content: [{ type: "text", text }], isError: false },
  };
}

const NO_LINKS = { resolve: () => undefined };

function render(entries: SessionEntryLike[], overrides: Record<string, unknown> = {}) {
  return renderConversationExport({
    meta: meta(),
    entries,
    unsent: [],
    masker: createSecretMasker([SECRET]),
    cwd: "/work",
    attachments: NO_LINKS,
    ...overrides,
  } as Parameters<typeof renderConversationExport>[0]);
}

test("現行ブランチは末尾から parentId を辿り、別ブランチの entry を含めない", () => {
  const entries = [
    user("a", null, "最初"),
    assistant("b", "a", [{ type: "text", text: "返答 1" }]),
    user("c", "b", "別ブランチ"),
    user("d", "b", "現行ブランチ"),
  ];
  assert.deepEqual(
    currentBranch(entries).map((entry) => entry.id),
    ["a", "b", "d"],
  );
  const { markdown } = render(entries);
  assert.match(markdown, /現行ブランチ/);
  assert.doesNotMatch(markdown, /別ブランチ/);
});

test("parentId が循環していても打ち切って返す", () => {
  const entries = [user("a", "b", "x"), user("b", "a", "y")];
  assert.ok(currentBranch(entries).length <= 2);
});

test("context_edit された失敗試行は除外の注記つきで出す", () => {
  const entries: SessionEntryLike[] = [
    user("a", null, "質問"),
    assistant("b", "a", [{ type: "text", text: "失敗した応答" }]),
    { type: "context_edit", id: "c", parentId: "b", timestamp: "t", targetId: "b", replacement: null },
    assistant("d", "c", [{ type: "text", text: "再試行の応答" }]),
  ];
  const { markdown } = render(entries);
  assert.match(markdown, /失敗した応答[\s\S]*取り消され/);
  assert.match(markdown, /再試行の応答/);
  assert.equal((markdown.match(/取り消され/g) ?? []).length, 1, "再試行の応答には注記を付けない");
});

test("compaction の境界を要約つきで出し、要約内の秘密もマスクする", () => {
  const entries: SessionEntryLike[] = [
    user("a", null, "古い質問"),
    {
      type: "compaction",
      id: "b",
      parentId: "a",
      timestamp: "t",
      summary: `要約 ${SECRET}`,
      firstKeptEntryId: "c",
      tokensBefore: 1,
    },
    user("c", "b", "新しい質問"),
  ];
  const { markdown } = render(entries);
  assert.match(markdown, /compaction/);
  assert.match(markdown, /要約 \[REDACTED\]/);
  assert.doesNotMatch(markdown, new RegExp(SECRET));
});

test("ツール出力・ask_user の質問と回答・未送信・meta の文字列から秘密を伏せる", () => {
  const entries: SessionEntryLike[] = [
    user("a", null, "実行して"),
    assistant("b", "a", [
      { type: "toolCall", id: "t1", name: "bash", arguments: { command: `echo ${SECRET}` } },
      {
        type: "toolCall",
        id: "t2",
        name: "ask_user",
        arguments: { questions: [{ question: `どれ? ${SECRET}`, options: [{ label: "はい" }, { label: "いいえ" }] }] },
      },
    ]),
    toolResult("c", "b", "t1", `out ${SECRET}`),
    {
      type: "message",
      id: "d",
      parentId: "c",
      timestamp: "t",
      message: {
        role: "toolResult",
        toolCallId: "t2",
        content: [{ type: "text", text: "answered" }],
        details: { answers: [{ selected: ["はい"], text: SECRET }] },
      },
    },
  ];
  const result = render(entries, {
    meta: meta({ title: `題名 ${SECRET}`, titleRequest: `依頼 ${SECRET}` }),
    unsent: [{ sendId: "s", text: `未送信 ${SECRET}`, at: 1 }],
  });
  assert.doesNotMatch(result.markdown, new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(result.meta), new RegExp(SECRET));
  assert.match(result.markdown, /未送信の入力/);
  assert.match(result.markdown, /out \[REDACTED\]/);
  assert.match(result.markdown, /どれ\? \[REDACTED\]/);
});

test("User の添付注記は同梱した実ファイルだけリンクにし、画像は埋め込み、SVG と未同梱は埋め込まない", () => {
  const files = new Map([
    [".u7agent/uploads/abc0123456/photo (1).png", "../attachments/photo%20%281%29.png"],
    [".u7agent/uploads/abc0123456/doc.pdf", "../attachments/doc.pdf"],
    [".u7agent/uploads/abc0123456/logo.svg", "../attachments/logo.svg"],
  ]);
  const text = [
    "見て",
    "",
    "<attached_files>",
    "- .u7agent/uploads/abc0123456/photo (1).png",
    "- .u7agent/uploads/abc0123456/doc.pdf",
    "- .u7agent/uploads/abc0123456/logo.svg",
    "- .u7agent/uploads/abc0123456/missing.png",
    "</attached_files>",
  ].join("\n");
  const { markdown } = render([user("a", null, text)], {
    attachments: { resolve: (path: string) => (files.has(path) ? { href: files.get(path) } : undefined) },
  });
  assert.match(markdown, /!\[photo \(1\)\.png\]\(\.\.\/attachments\/photo%20%281%29\.png\)/);
  assert.match(markdown, /- \[doc\.pdf\]\(\.\.\/attachments\/doc\.pdf\)/);
  assert.doesNotMatch(markdown, /!\[logo\.svg\]/, "SVG は埋め込まない");
  assert.match(markdown, /- \[logo\.svg\]\(/);
  assert.match(markdown, /^- missing\.png$/m, "未同梱はリンクを張らず名前だけ");
  assert.doesNotMatch(markdown, /<attached_files>/);
});

test("壊れた session.jsonl は注記つきで出し、警告に残す (全体を止めない)", () => {
  const result = render([], { damagedReason: "Unexpected token" });
  assert.match(result.markdown, /壊れていて読めません/);
  assert.equal(result.warnings.length, 1);
});

test("片付け待ちの会話は旧履歴を出さず 0 件で出し、警告に残す", () => {
  const result = render([user("a", null, "旧い履歴")], { historySuppressed: true });
  assert.doesNotMatch(result.markdown, /旧い履歴/);
  assert.equal(result.messageCount, 0);
  assert.equal(result.warnings.length, 1);
});

test("本文に含まれるバッククォートがツール出力のコードブロックを壊さない", () => {
  const entries: SessionEntryLike[] = [
    user("a", null, "q"),
    assistant("b", "a", [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo" } }]),
    toolResult("c", "b", "t1", "```\nnested\n```"),
  ];
  const { markdown } = render(entries);
  assert.match(markdown, /````\n```\nnested\n```\n````/);
});

test("文脈のリセットをまたいで旧履歴を残し、境界と注記を出して件数は両側を数える", () => {
  const marker: SessionEntryLike = {
    type: "custom",
    customType: "u7agent:context-reset",
    id: "r",
    parentId: null,
    timestamp: "t",
    data: { at: 1 },
  };
  const entries = [
    user("a", null, "旧の質問"),
    assistant("b", "a", [{ type: "text", text: "旧の返答" }]),
    marker,
    user("c", "r", "新しい質問"),
  ];

  assert.deepEqual(
    currentBranch(entries).map((entry) => entry.id),
    ["a", "b", "r", "c"],
    "境界は新しい root だが、旧履歴を書き出しから落とさない",
  );
  const { markdown, messageCount } = render(entries);
  assert.equal(messageCount, 3);
  assert.ok(markdown.indexOf("旧の質問") < markdown.indexOf("ここでコンテキストをクリアしました"));
  assert.ok(markdown.indexOf("ここでコンテキストをクリアしました") < markdown.indexOf("新しい質問"));
  assert.equal(markdown.match(/モデルには渡されていません/g)?.length, 2, "境界より前の発言だけに注記する");
});

test("公開の承認は、公開元・回答・結末だけを書き出し、秘密を伏せる", () => {
  const publish = {
    directory: "dist",
    sourcePath: `projects/${SECRET}/dist`,
    target: { kind: "create" },
    files: 2,
    bytes: 10,
    commonExcludeNames: [],
    savedExcludeNames: [],
    addedExcludeNames: [],
    autoExcluded: { files: [], truncated: false },
    released: [],
    agent: { name: null, excludes: [] },
    result: { status: "published", id: "abc", url: "https://u7s-abc.demo.workers.dev/" },
  };
  const call = { type: "toolCall", id: "c1", name: "publish_static_content", arguments: { directory: "dist" } };
  const result = toolResult("r1", "a1", "c1", "Static content published.");
  Object.assign(result.message as object, { details: { publish, answers: [{ index: 0, approval: true }] } });
  const { markdown } = render([user("u1", null, "公開して"), assistant("a1", "u1", [call]), result]);
  assert.match(markdown, /公開の承認/);
  assert.match(markdown, /\*\*回答:\*\* 公開する/);
  assert.match(markdown, /https:\/\/u7s-abc\.demo\.workers\.dev\//);
  assert.equal(markdown.includes(SECRET), false);
});

test("Issue の更新の承認は、変えた項目と結末を、登録済みの値を伏せて残す", () => {
  const url = "https://github.com/owner/repo/issues/7";
  const githubIssue = {
    publicationId: "00000000-0000-4000-8000-000000000001",
    sessionId: "s",
    repository: "owner/repo",
    issue: { number: 7, url, title: "前の題名", issue: true },
    title: "新しい題名",
    body: `新しい本文 ${SECRET}`,
    labels: null,
    state: "completed",
    before: { title: "前の題名", body: "前の本文", labels: ["bug"], state: "open", updatedAt: "x" },
    expiresAt: 1,
    result: { status: "posted", url, error: null },
  };
  const entries: SessionEntryLike[] = [
    user("1", null, "閉じて"),
    assistant("2", "1", [{ type: "toolCall", id: "t", name: "github_issue", arguments: {} }]),
    {
      type: "message",
      id: "3",
      parentId: "2",
      timestamp: "t",
      message: {
        role: "toolResult",
        toolCallId: "t",
        content: [],
        details: { githubIssue, answers: [{ index: 0, approval: true }] },
        timestamp: 3,
      },
    },
  ];
  const text = JSON.stringify(render(entries));
  for (const part of [
    "Issue #7",
    "前の題名 → 新しい題名",
    "完了として閉じる",
    "新しい本文 [REDACTED]",
    "書き込み済み",
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes("ラベル") && !text.includes(SECRET));
});
