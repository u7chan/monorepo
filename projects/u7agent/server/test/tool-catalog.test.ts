// `tool-catalog.ts` と `tool-plan.ts` (`sessionToolPlan` / `hostToolDefinitions`) の検証
// (実サンドボックス・実 SDK は使わない)。

import assert from "node:assert/strict";
import test from "node:test";
import { hostToolDefinitions, investigationTools, sessionToolPlan, type SessionToolPlan } from "../src/tool-plan";
import { ASK_USER_TOOL_NAME } from "../src/wait-total";
import { IMAGE_TOOL_NAME } from "../src/image-tools";
import {
  GITHUB_PULL_REQUEST_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
} from "../src/wait-total";
import { INVESTIGATE_TOOL_NAME } from "../src/investigate-tool";
import { REQUEST_NETWORK_ACCESS_TOOL_NAME } from "../src/request-network-access-tool";
import { PUBLISH_STATIC_CONTENT_TOOL_NAME } from "../src/publish-static-content-tool";
import { REMOTE_TOOL_NAMES } from "../src/sandbox/remote-tools";
import { UPDATE_PLAN_TOOL_NAME } from "../src/plan-tool";
import { SERVE_TOOL_NAME } from "../src/serve-tool";
import { SPEECH_TOOL_NAME } from "../src/speech-tools";
import { BGM_TOOL_NAME } from "../src/bgm-tools";
import { toolCatalog, type ToolAvailability } from "../src/tool-catalog";
import { WEB_SEARCH_TOOL_NAME } from "../src/web-search-tool";

const ALL_SANDBOX_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

const OPEN: ToolAvailability = {
  sandboxTools: ALL_SANDBOX_TOOLS,
  imageGeneration: { enabled: true, reason: null },
  contentGeneration: true,
  contentGenerationConfigured: true,
  webSearch: true,
  serve: true,
  askUser: true,
  updatePlan: true,
  requestNetworkAccess: true,
  publishStaticContent: true,
  githubPullRequest: true,
  investigate: true,
};

/** レジストリの app グループと `enabled` の並び */
const APP_TOOL_NAMES = [
  WEB_SEARCH_TOOL_NAME,
  IMAGE_TOOL_NAME,
  SPEECH_TOOL_NAME,
  BGM_TOOL_NAME,
  SERVE_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  UPDATE_PLAN_TOOL_NAME,
  PUBLISH_STATIC_CONTENT_TOOL_NAME,
  GITHUB_PULL_REQUEST_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
  INVESTIGATE_TOOL_NAME,
];

/** `tools` の名前へ app ツールが追加される順 (tool-plan.ts の with* チェーン) */
const REGISTERED_APP_NAMES = [
  IMAGE_TOOL_NAME,
  SPEECH_TOOL_NAME,
  BGM_TOOL_NAME,
  SERVE_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  UPDATE_PLAN_TOOL_NAME,
  REQUEST_NETWORK_ACCESS_TOOL_NAME,
  PUBLISH_STATIC_CONTENT_TOOL_NAME,
  GITHUB_PULL_REQUEST_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
  INVESTIGATE_TOOL_NAME,
];

function entry(name: string, availability: ToolAvailability = OPEN) {
  const found = toolCatalog(availability).find((tool) => tool.name === name);
  assert.ok(found, `${name} がレジストリに無い`);
  return found;
}

/** 意図的に全 OFF にした組み合わせは、アプリ側の理由コードとして出る */
test("レジストリは作業ツールとアプリのツールを種別つきで並べる", () => {
  const catalog = toolCatalog(OPEN);
  assert.equal(catalog.length, 21);
  assert.deepEqual(
    catalog.filter((tool) => tool.group === "sandbox").map((tool) => tool.name),
    ALL_SANDBOX_TOOLS,
  );
  assert.deepEqual(
    catalog
      .filter((tool) => tool.group === "sandbox")
      .map((tool) => tool.name)
      .toSorted(),
    REMOTE_TOOL_NAMES.toSorted(),
    "作業ツールはサンドボックスの提供リストと一致する",
  );
  assert.deepEqual(
    catalog.filter((tool) => tool.group === "app").map((tool) => tool.name),
    APP_TOOL_NAMES,
  );
  for (const tool of catalog) {
    assert.equal(tool.available, true);
    assert.equal(tool.description.length > 0, true, `${tool.name} に画面用の説明が無い`);
    // available のときは理由コードを載せない (画面が「使えない」と読み違えない)
    assert.equal(Object.hasOwn(tool, "reason"), false);
  }
});

test("作業ツールの可否は PI_AGENT_TOOLS の実効で決まり、外れた名前は理由付きで返る", () => {
  const limited = toolCatalog({ ...OPEN, sandboxTools: ["read", "grep"] });
  assert.deepEqual(
    limited.filter((tool) => tool.available).map((tool) => tool.name),
    ["read", "grep", ...APP_TOOL_NAMES],
  );
  assert.deepEqual(
    limited.filter((tool) => tool.reason === "deploy_allowlist").map((tool) => tool.name),
    ["bash", "edit", "write", "find", "ls"],
  );
  // デプロイ側の上限はアプリのツールには掛からない (docs/api-catalog.md)
  assert.equal(entry(SERVE_TOOL_NAME, { ...OPEN, sandboxTools: [] }).available, true);
});

test("アプリのツールはキー・認証・実行時トグル・実体の有無で止まり、理由コードが変わる", () => {
  // キー未設定だけは no_key。行は残し、画面が「キーを設定すれば使える」と伝える
  const noKey = {
    ...OPEN,
    imageGeneration: { enabled: false, reason: "no_key" as const },
    contentGeneration: false,
    contentGenerationConfigured: false,
  };
  assert.deepEqual(entry(IMAGE_TOOL_NAME, noKey), {
    name: IMAGE_TOOL_NAME,
    description: entry(IMAGE_TOOL_NAME).description,
    group: "app",
    available: false,
    reason: "no_key",
  });
  assert.equal(entry(SPEECH_TOOL_NAME, noKey).reason, "no_key");
  assert.equal(entry(BGM_TOOL_NAME, noKey).reason, "no_key");

  // Codex を選んでサインインが無いときは no_auth。APIキーの登録を促さない
  const noAuth = { ...OPEN, imageGeneration: { enabled: false, reason: "no_auth" as const } };
  assert.equal(entry(IMAGE_TOOL_NAME, noAuth).reason, "no_auth");

  // Codex の認証だけで開くのは画像だけ。音声 / BGM は OpenRouter のキーが要る
  const codexOnly = {
    ...OPEN,
    imageGeneration: { enabled: true, reason: null },
    contentGeneration: false,
    contentGenerationConfigured: false,
  };
  assert.equal(entry(IMAGE_TOOL_NAME, codexOnly).available, true, "Codex の認証で画像は開く");
  assert.equal(entry(SPEECH_TOOL_NAME, codexOnly).reason, "no_key");
  assert.equal(entry(BGM_TOOL_NAME, codexOnly).reason, "no_key");

  // キーはあるが設定で OFF。画面は「アプリ側で無効」と出し、キーの登録を促さない
  const disabled = {
    ...OPEN,
    imageGeneration: { enabled: false, reason: "app_disabled" as const },
    contentGeneration: false,
    contentGenerationConfigured: true,
  };
  for (const name of [IMAGE_TOOL_NAME, SPEECH_TOOL_NAME, BGM_TOOL_NAME]) {
    assert.equal(entry(name, disabled).reason, "app_disabled", name);
  }

  for (const [name, patch] of [
    [WEB_SEARCH_TOOL_NAME, { webSearch: false }],
    [SERVE_TOOL_NAME, { serve: false }],
    [ASK_USER_TOOL_NAME, { askUser: false }],
    [UPDATE_PLAN_TOOL_NAME, { updatePlan: false }],
    [PUBLISH_STATIC_CONTENT_TOOL_NAME, { publishStaticContent: false }],
    [GITHUB_PULL_REQUEST_TOOL_NAME, { githubPullRequest: false }],
    [GITHUB_READ_TOOL_NAME, { githubPullRequest: false }],
    [GITHUB_COMMENT_TOOL_NAME, { githubPullRequest: false }],
    [GITHUB_REVIEW_TOOL_NAME, { githubPullRequest: false }],
    [GITHUB_ISSUE_TOOL_NAME, { githubPullRequest: false }],
    [INVESTIGATE_TOOL_NAME, { investigate: false }],
  ] as const) {
    const tool = entry(name, { ...OPEN, ...patch });
    assert.equal(tool.available, false, name);
    assert.equal(tool.reason, "app_disabled", name);
  }
});

/** 実効はアプリ側 ∩ エージェントの許可リスト。tools の名前と customTools の enabled を同じ判定から作る */
test("sessionToolPlan は許可リストの積を取り、tools と enabled が一致する", () => {
  const all = sessionToolPlan({ base: ALL_SANDBOX_TOOLS, availability: OPEN, investigation: false });
  assert.deepEqual(all.names, [...ALL_SANDBOX_TOOLS, ...REGISTERED_APP_NAMES]);
  // `enabled` は customTools 用の対象 (アプリのツール) だけを持ち、`names` のアプリ分と一致する
  assert.deepEqual([...all.enabled].toSorted(), REGISTERED_APP_NAMES.toSorted());

  // 未指定 = 全部 ON、`[]` = すべて OFF。どちらも「アプリ側の実効」を上限とする
  const off = sessionToolPlan({ base: ALL_SANDBOX_TOOLS, toolNames: [], availability: OPEN, investigation: false });
  assert.deepEqual(off.names, []);
  assert.deepEqual([...off.enabled], []);

  const readOnly = sessionToolPlan({
    base: ALL_SANDBOX_TOOLS,
    toolNames: ["read", "bash"],
    availability: OPEN,
    investigation: false,
  });
  assert.deepEqual(readOnly.names, ["read", "bash", REQUEST_NETWORK_ACCESS_TOOL_NAME]);
  assert.deepEqual([...readOnly.enabled], [REQUEST_NETWORK_ACCESS_TOOL_NAME]);

  const sandboxOnly = sessionToolPlan({
    base: ALL_SANDBOX_TOOLS,
    toolNames: ["read", "bash", SERVE_TOOL_NAME],
    availability: OPEN,
    investigation: false,
  });
  assert.deepEqual(sandboxOnly.names, ["read", "bash", SERVE_TOOL_NAME, REQUEST_NETWORK_ACCESS_TOOL_NAME]);
  assert.deepEqual([...sandboxOnly.enabled], [SERVE_TOOL_NAME, REQUEST_NETWORK_ACCESS_TOOL_NAME]);

  // アプリ側が止めているツールは許可リストに入れても公開しない (安全側)
  const appOff = sessionToolPlan({
    base: ALL_SANDBOX_TOOLS,
    toolNames: [SERVE_TOOL_NAME, IMAGE_TOOL_NAME],
    availability: {
      ...OPEN,
      serve: false,
      imageGeneration: { enabled: false, reason: "no_key" },
      contentGeneration: false,
    },
    investigation: false,
  });
  assert.deepEqual(appOff.names, []);
  assert.deepEqual([...appOff.enabled], []);

  // 一覧に無い保存名 (改名・削除済み) が混ざっても落ちず、その名前だけが無視される
  const unknown = sessionToolPlan({
    base: ALL_SANDBOX_TOOLS,
    toolNames: ["read", "gone"],
    availability: OPEN,
    investigation: false,
  });
  assert.deepEqual(unknown.names, ["read"]);

  // 作業ツールはレジストリで絞らない (PI_AGENT_TOOLS の設定ミスを UnknownRemoteToolError で出すため)
  const platform = sessionToolPlan({
    base: [...ALL_SANDBOX_TOOLS, "powershell"],
    availability: OPEN,
    investigation: false,
  });
  assert.equal(platform.sandbox.includes("powershell"), true);
});

/** 実体の無いツールは、公開の判定 (sessionToolPlan) と食い違わないよう定義も組まない */
test("hostToolDefinitions は実体が未設定のツールの定義を組まない", () => {
  let built = 0;
  const build = () => {
    built += 1;
    return [];
  };

  assert.deepEqual(hostToolDefinitions(null, build), []);
  assert.equal(built, 0);

  assert.deepEqual(
    hostToolDefinitions({ name: SERVE_TOOL_NAME }, (host) => {
      built += 1;
      assert.equal(host.name, SERVE_TOOL_NAME);
      return [];
    }),
    [],
  );
  assert.equal(built, 1);
});

test("子セッションは作業ツールだけを引き継ぎ、親の許可リストとの積で減る", () => {
  const child: SessionToolPlan = sessionToolPlan({
    base: investigationTools(ALL_SANDBOX_TOOLS),
    toolNames: ["read", "bash", "write", SERVE_TOOL_NAME],
    availability: OPEN,
    investigation: true,
  });
  // 読み取り専用の集合 ∩ 親の許可リスト。write とアプリのツールは子へ渡さない
  assert.deepEqual(child.names, ["read", "bash"]);
  assert.deepEqual(child.sandbox, ["read", "bash"]);
  assert.deepEqual([...child.enabled], []);

  // 親が全部 ON なら子は読み取り専用の全部
  const open = sessionToolPlan({
    base: investigationTools(ALL_SANDBOX_TOOLS),
    availability: OPEN,
    investigation: true,
  });
  assert.deepEqual(open.names, ["read", "grep", "find", "ls", "bash"]);
});

test("承認ツールは許可リストでは外せず、bash を使える会話にだけ付く", () => {
  const plan = (toolNames: string[] | undefined, investigation = false) =>
    sessionToolPlan({ base: ALL_SANDBOX_TOOLS, toolNames, availability: OPEN, investigation }).names;
  assert.deepEqual(plan(["bash"]), ["bash", REQUEST_NETWORK_ACCESS_TOOL_NAME]);
  assert.deepEqual(plan(["read"]), ["read"]);
  assert.deepEqual(plan(["read", REQUEST_NETWORK_ACCESS_TOOL_NAME]), ["read"]);
  assert.equal(plan(undefined, true).includes(REQUEST_NETWORK_ACCESS_TOOL_NAME), false);
  assert.equal(
    toolCatalog(OPEN).some((tool) => tool.name === REQUEST_NETWORK_ACCESS_TOOL_NAME),
    false,
  );
});
