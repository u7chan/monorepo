// 管理一覧の共有物の行の描画。client に DOM テスト基盤が無いため、react-dom/server の静的描画で
// URL・コピー・メタ情報・操作の出し分けを固定する（停止中の URL は公開実績がある行だけ。
// 行は状態ごとの主操作 1 つだけを持ち、更新 / QR / 停止 / 名前の変更 / 削除は ⋯ に集める）。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { SHARED_CONTENT_SESSION_MISSING_NOTE, SHARED_CONTENT_UNDEPLOYED_NOTE } from "../src/lib/sharedContents";
import { SHARED_CONTENT_RELEASED_BROKEN_ROW_NOTE } from "../src/lib/sharedContentDangerous";
import { SHARED_CONTENT_EXTRA_BROKEN_ROW_NOTE } from "../src/lib/sharedContentExtraExcludes";
import type { SharedContentResponse } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { SharedContentRow } = await import("../src/components/sharing-settings/SharedContentRow");

const URL_PUBLISHED = "https://u7s-abc123.demo.workers.dev/";
/** 公開が一度でも成功した時刻。`publishedAt` が無い published / stopped は未デプロイ（要更新） */
const PUBLISHED_AT = 1_000;

/** 既定は正常な公開済み。未デプロイは `publishedAt: null` を明示する */
const item = (overrides: Partial<SharedContentResponse> = {}): SharedContentResponse => ({
  id: "abc123",
  sessionId: "s1",
  name: "dist",
  sourcePath: "projects/app/dist",
  sourceKind: "directory",
  provider: "cloudflare",
  status: "published",
  publicUrl: URL_PUBLISHED,
  createdAt: 1,
  updatedAt: 1,
  publishedAt: PUBLISHED_AT,
  stoppedAt: null,
  lastError: null,
  thumbnail: null,
  extraExcludeNames: [],
  releasedPaths: [],
  autoExcluded: null,
  ...overrides,
});

function render(
  content: SharedContentResponse,
  {
    narrow = false,
    sessionMissing = false,
    sessionBusy = false,
    busy = null,
    bulkActive = false,
    copied = false,
  }: {
    narrow?: boolean;
    sessionMissing?: boolean;
    sessionBusy?: boolean;
    busy?: { kind: "rename" } | null;
    bulkActive?: boolean;
    copied?: boolean;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(SharedContentRow, {
      item: content,
      narrow,
      sessionMissing,
      sessionBusy,
      session: undefined,
      busy,
      bulkActive,
      error: undefined,
      copied,
      copyFailure: undefined,
      onQr: () => {},
      onOpenThumbnail: () => {},
      onDropThumbnailFiles: () => {},
      onCopy: () => {},
      onRename: () => {},
      onUpdate: () => {},
      onStop: () => {},
      onResume: () => {},
      onRetry: () => {},
      onDelete: () => {},
    }),
  );
}

function buttonMarkup(html: string): string[] {
  return html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
}

/** ボタンのラベル。アイコンだけのボタン (⋯ と URL コピー) は空文字で並ぶ */
function buttonLabels(html: string): string[] {
  return buttonMarkup(html).map((markup) => markup.replace(/<[^>]*>/g, "").trim());
}

/**
 * ⋯ の popover。静的描画でも DOM に残るので、行の操作と混ぜずに数える。
 * `popover="auto"` の div を、入れ子の div を数えて閉じ位置まで切り出す。
 */
function menuHtml(html: string): string {
  return divBlock(html, 'popover="auto"');
}

/** ⋯ を除いた行の本文。行に出していない時刻が混ざっていないかを見る */
function rowHtml(html: string): string {
  return html.replace(menuHtml(html), "");
}

/** 指定の属性を持つ div を、入れ子を数えて閉じタグまで切り出す */
function divBlock(html: string, marker: string): string {
  const at = html.indexOf(marker);
  if (at === -1) return "";
  const start = html.lastIndexOf("<div", at);
  let depth = 1;
  let index = start + 4;
  while (index < html.length) {
    const open = html.indexOf("<div", index);
    const close = html.indexOf("</div>", index);
    if (close === -1) break;
    if (open !== -1 && open < close) {
      depth += 1;
      index = open + 4;
    } else {
      depth -= 1;
      index = close + 6;
      if (depth === 0) return html.slice(start, index);
    }
  }
  return "";
}

/** 行に並ぶ操作 (リンクも含む)。⋯ の中身とは分けて数える */
function rowLabels(html: string): string[] {
  const row = divBlock(html, 'aria-label="共有物の操作"');
  return (row.match(/<(?:button|a)[^>]*>[\s\S]*?<\/(?:button|a)>/g) ?? []).map((markup) =>
    markup.replace(/<[^>]*>/g, "").trim(),
  );
}

function menuLabels(html: string): string[] {
  return buttonLabels(menuHtml(html));
}

/** 最初に一致したボタンの開始タグ。主操作は ⋯ の中身より前に描かれる */
function buttonTag(html: string, label: string): string {
  const button = buttonMarkup(html).find((markup) => markup.replace(/<[^>]*>/g, "").trim() === label);
  assert.ok(button, `${label} ボタンが無い`);
  return button.slice(0, button.indexOf(">") + 1);
}

test("公開済み: URL にコピーを添え、行は開くだけ、⋯ に名前 / 更新 / QR / 停止 / 削除を出す", () => {
  const html = render(item());
  assert.match(html, /公開済み/);
  assert.ok(html.includes(URL_PUBLISHED), "URL を出す");
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`), "URL は開けるリンクにする");
  assert.ok(html.includes('aria-label="URL をコピー"'), "コピーは URL の右端のアイコンボタン");
  assert.deepEqual(rowLabels(html), ["開く"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "更新", "QR コード", "停止", "削除"]);
  assert.equal(html.includes(SHARED_CONTENT_UNDEPLOYED_NOTE), false);
});

test("⋯ の先頭: 行から落とした公開 / 停止の時刻だけを出す", () => {
  const html = render(item({ stoppedAt: 2_000 }));
  const menu = menuHtml(html);
  assert.match(menu, /<dt[^>]*>公開<\/dt>/, "公開の時刻は ⋯ に出す");
  assert.match(menu, /<dt[^>]*>停止<\/dt>/, "停止の時刻は ⋯ に出す");
  // 行のメタは更新だけにする（時刻の数で行の高さを変えない）
  const row = rowHtml(html);
  assert.match(row, /<b[^>]*>更新<\/b>/);
  assert.doesNotMatch(row, /<b[^>]*>公開<\/b>/);
  assert.doesNotMatch(row, /<b[^>]*>停止<\/b>/);
  // 一度も公開していない行は ⋯ の補足を出さない（空の見出しを作らない）
  const never = menuHtml(render(item({ status: "failed", publishedAt: null })));
  assert.doesNotMatch(never, /<dt[^>]*>公開<\/dt>/);
  assert.doesNotMatch(never, /<dt[^>]*>停止<\/dt>/);
});

test("公開済みの ⋯: 名前の変更が先頭で、破壊的な削除は最後に置く", () => {
  const labels = menuLabels(render(item()));
  assert.equal(labels[0], "名前を変更");
  assert.equal(labels.at(-1), "削除");
});

test("狭い面の公開済み: 幅で操作を分けず、行は開くだけにする", () => {
  const html = render(item(), { narrow: true });
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`), "主操作の開くをリンクで出す");
  assert.ok(html.includes('aria-label="URL をコピー"'), "コピーは URL の右端に残す");
  assert.deepEqual(rowLabels(html), ["開く"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "更新", "QR コード", "停止", "削除"]);
});

test("操作中: ⋯ を出さず、二度目の操作を始められない", () => {
  const html = render(item(), { busy: { kind: "rename" } });
  assert.equal(html.includes("のその他の操作"), false);
  assert.match(html, /変更中…完了まで操作できません。/);
  assert.deepEqual(rowLabels(html), []);
});

test("一括停止中: 個別の操作と ⋯ を止め、外部リンクは残す", () => {
  const html = render(item(), { bulkActive: true });
  assert.equal(html.includes("その他の操作"), false, "⋯ を出さない");
  const copy = buttonMarkup(html).find((markup) => markup.includes('aria-label="URL をコピー"')) ?? "";
  assert.ok(copy.includes("disabled"), "URL コピーを押せない");
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`), "外部リンクの閲覧は残す");
});

test("コピー成功: アイコンのラベルをコピー済みへ変える", () => {
  const html = render(item(), { copied: true });
  assert.ok(html.includes('aria-label="URL をコピーしました"'));
  assert.equal(html.includes('aria-label="URL をコピー"'), false);
});

test("メタ情報: 公開元・会話・更新を区切り記号なしで 1 行に並べる", () => {
  const html = renderToStaticMarkup(
    createElement(SharedContentRow, {
      item: item(),
      narrow: false,
      sessionMissing: false,
      sessionBusy: false,
      session: { sessionId: "s1", title: "会話の題", createdAt: 1, updatedAt: 1 } as never,
      busy: null,
      error: undefined,
      copied: false,
      copyFailure: undefined,
      onQr: () => {},
      onOpenThumbnail: () => {},
      onDropThumbnailFiles: () => {},
      onCopy: () => {},
      onRename: () => {},
      onUpdate: () => {},
      onStop: () => {},
      onResume: () => {},
      onRetry: () => {},
      onDelete: () => {},
    }),
  );
  assert.match(html, /公開元/);
  assert.match(html, /会話の題/);
  assert.match(html, /更新/);
  assert.doesNotMatch(html, /[・·]/);
});

test("未デプロイの公開済み: URL とコピーを出さず、行は更新、⋯ は名前を変更 / 削除にする", () => {
  const html = render(item({ publishedAt: null, lastError: "Worker の作成に失敗しました" }));
  assert.match(html, /要更新/);
  assert.ok(html.includes(SHARED_CONTENT_UNDEPLOYED_NOTE), "更新へ案内する");
  assert.equal(html.includes("公開済み"), false, "実体が無いのに公開済みと言わない");
  assert.equal(html.includes("workers.dev/"), false, "URL を出さない");
  assert.equal(html.includes('aria-label="URL をコピー"'), false);
  assert.deepEqual(rowLabels(html), ["更新"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "削除"]);
  // 最後の失敗理由は固定文言とは別行で添える（判定には使わない）
  assert.match(html, /Worker の作成に失敗しました/);
});

test("未デプロイの停止中: 再公開を出さず、行は更新だけにする", () => {
  const html = render(item({ status: "stopped", publishedAt: null }));
  assert.match(html, /要更新/);
  assert.equal(html.includes("停止中"), false);
  assert.equal(html.includes("再公開"), false);
  assert.deepEqual(rowLabels(html), ["更新"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "削除"]);
});

test("正常な停止中: URL は淡色の記録として残し、開く / コピーを出さず、再公開を出す", () => {
  const html = render(item({ status: "stopped", stoppedAt: 2_000 }));
  assert.match(html, /停止中/);
  assert.ok(html.includes(URL_PUBLISHED), "停止中でも URL は残す");
  assert.equal(html.includes(`href="${URL_PUBLISHED}"`), false, "停止中は開かせない");
  assert.equal(html.includes('aria-label="URL をコピー"'), false, "停止中はコピーさせない");
  assert.equal(html.includes("bg-raised"), false, "URL のバーを出さない（コピーの無いバーを残さない）");
  assert.deepEqual(rowLabels(html), ["再公開"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "削除"]);
  assert.equal(html.includes(SHARED_CONTENT_UNDEPLOYED_NOTE), false);
});

test("狭い面の未デプロイ: 主操作を更新にし、URL コピーを出さない", () => {
  const html = render(item({ status: "stopped", publishedAt: null }), { narrow: true });
  assert.ok(html.includes(SHARED_CONTENT_UNDEPLOYED_NOTE));
  assert.equal(html.includes('aria-label="URL をコピー"'), false);
  assert.equal(html.includes(">再公開<"), false);
  assert.deepEqual(rowLabels(html), ["更新"]);
  assert.equal(buttonTag(html, "更新").includes("disabled"), false, "セッションが生きていれば押せる");
});

test("狭い面のセッション削除済みの更新: disabled と、押せない理由を出す", () => {
  const html = render(item({ status: "stopped", publishedAt: null }), { narrow: true, sessionMissing: true });
  const primary = buttonTag(html, "更新");
  assert.equal(primary.includes("disabled"), true);
  assert.ok(primary.includes(`title="${SHARED_CONTENT_SESSION_MISSING_NOTE}"`), "できない理由を出す");
});

test("失敗: 理由を出し、URL とコピーは出さない", () => {
  const html = render(
    item({ status: "failed", publicUrl: null, publishedAt: null, lastError: "index.html がありません" }),
  );
  assert.match(html, /公開できませんでした/);
  assert.match(html, /index\.html がありません/);
  assert.equal(html.includes("workers.dev/"), false);
  assert.equal(html.includes('aria-label="URL をコピー"'), false);
  assert.deepEqual(rowLabels(html), ["公開を再試行"]);
  assert.deepEqual(menuLabels(html), ["名前を変更", "削除"]);
});

test("結果不明: 理由を補足に出し、停止だけを出す（⋯ は出さない）", () => {
  const html = render(item({ status: "publishing", publishedAt: null, lastError: "公開の結果を確認できませんでした" }));
  assert.match(html, /結果不明/);
  assert.match(html, /公開の結果を確認できませんでした/);
  assert.deepEqual(rowLabels(html), ["停止"]);
  assert.deepEqual(menuLabels(html), []);
  assert.equal(html.includes("のその他の操作"), false);
});

test("公開中: URL を出さず、完了したら表示することを添え、操作も出さない", () => {
  const html = render(item({ status: "publishing", publishedAt: null }));
  assert.match(html, /公開中/);
  assert.equal(html.includes("workers.dev/"), false);
  assert.match(html, /公開が完了すると URL を表示します/);
  assert.deepEqual(rowLabels(html), []);
  assert.deepEqual(menuLabels(html), []);
});

test("コピー失敗: URL を選択してコピーする逃げ道を示す", () => {
  const html = renderToStaticMarkup(
    createElement(SharedContentRow, {
      item: item(),
      narrow: false,
      sessionMissing: false,
      sessionBusy: false,
      session: undefined,
      busy: null,
      error: undefined,
      copied: false,
      copyFailure: "denied",
      onQr: () => {},
      onOpenThumbnail: () => {},
      onDropThumbnailFiles: () => {},
      onCopy: () => {},
      onRename: () => {},
      onUpdate: () => {},
      onStop: () => {},
      onResume: () => {},
      onRetry: () => {},
      onDelete: () => {},
    }),
  );
  assert.match(html, /コピーできませんでした。URL を選択してコピーしてください。/);
});

test("この公開物の除外: 有無と名前を行に出し、次の更新で使う値だと示す", () => {
  const html = render(item({ status: "published", extraExcludeNames: ["notes.md", "drafts"] }));
  assert.match(html, /この公開物の除外 2 件（次の更新で使います）/);
  assert.match(html, />notes\.md</);
  assert.match(html, />drafts</);
  assert.equal(render(item({ status: "published" })).includes("この公開物の除外"), false);
});

test("この公開物の除外: 保存値が壊れた行は更新と再試行だけを理由付きで止める", () => {
  for (const [status, label] of [
    ["published", "更新"],
    ["failed", "公開を再試行"],
  ] as const) {
    const html = render(item({ status, extraExcludeNames: null }));
    assert.ok(html.includes(SHARED_CONTENT_EXTRA_BROKEN_ROW_NOTE));
    const button = buttonMarkup(html).find((markup) => markup.replace(/<[^>]*>/g, "").includes(label));
    assert.match(button ?? "", / disabled=""/, label);
    const remove = buttonMarkup(html).find((markup) => markup.replace(/<[^>]*>/g, "").trim() === "削除");
    assert.ok(remove && !/ disabled=""/.test(remove), "削除は使える");
  }
});

test("危険なファイル: 解除済みと直近の自動除外を行で確認できる", () => {
  const html = render(
    item({
      releasedPaths: ["docs/demo.key"],
      autoExcluded: { files: [{ path: ".env", reason: "env" }], truncated: false, confirmed: true },
    }),
  );
  assert.match(html, /除外を解除 1 件/);
  assert.ok(html.includes("docs/demo.key"));
  assert.match(html, /自動除外 1 件/);
  assert.ok(html.includes("環境設定"));
});

test("危険なファイル: 解除の保存値が壊れた行は再試行を理由付きで止める", () => {
  const html = render(item({ status: "failed", publishedAt: null, releasedPaths: null }));
  assert.ok(html.includes(SHARED_CONTENT_RELEASED_BROKEN_ROW_NOTE));
  assert.match(html, /<button[^>]*disabled=""[^>]*title="[^"]*更新できません"/);
});
