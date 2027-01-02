// 共有ダイアログの描画。client に DOM テスト基盤が無いため、react-dom/server の静的描画で
// 確認 → 受付 → 結果の出し分け、確認画面の URL の有無、失敗理由が固定文言だけであることを固定する。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import type { SharedContentsController } from "../src/hooks/useSharedContents";
import { SHARE_EXTRA_BROKEN_NOTE, SHARE_EXTRA_RESOLVING_NOTE } from "../src/lib/sharedContentExtraExcludes";
import {
  SHARE_DANGEROUS_LIVE_NOTE,
  SHARE_DANGEROUS_NONE_NOTE,
  SHARE_DANGEROUS_UNCHECKED_NOTE,
  SHARE_RELEASED_BROKEN_NOTE,
} from "../src/lib/sharedContentDangerous";
import {
  SHARE_CLOSE_HINT,
  SHARE_CONFIRM_NOTES,
  SHARE_CONFIRM_SUMMARY,
  SHARE_CREATE_SECONDARY_NOTE,
  SHARE_NAME_LOCKED_NOTE,
  SHARE_NAME_MAX_LENGTH,
  SHARE_PREVIEW_FAILED_UPDATE_HINT,
  SHARE_PUBLISHING_NOTE,
  SHARE_RUNNING_NOTE,
  SHARE_TARGET_MISSING_NOTE,
  SHARE_UPDATE_CONFIRM_NOTES,
  SHARE_UPDATE_NOTE_INCOMPLETE,
  SHARE_UPDATE_NOTE_LIVE,
  SHARE_UPDATE_NOTE_STOPPED,
  SHARED_CONTENT_UNDEPLOYED_NOTE,
  sharedContentCreateBody,
  shareExtraTarget,
  sharedContentWithSourcePath,
} from "../src/lib/sharedContents";
import type { SharedContentPreviewResponse, SharedContentResponse } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { ShareContentDialogView } = await import("../src/components/ShareContentDialog");

const URL_PUBLISHED = "https://u7s-abc123.demo.workers.dev/";
/** 公開が一度でも成功した時刻。`publishedAt` が無い published / stopped は未デプロイ（要更新） */
const PUBLISHED_AT = 1_000;

const item = (overrides: Partial<SharedContentResponse> = {}): SharedContentResponse => ({
  id: "abc123",
  sessionId: "s1",
  name: "dist",
  sourcePath: "projects/app/dist",
  sourceKind: "directory",
  provider: "cloudflare",
  status: "publishing",
  publicUrl: URL_PUBLISHED,
  createdAt: 1,
  updatedAt: 1,
  publishedAt: null,
  stoppedAt: null,
  lastError: null,
  thumbnail: null,
  thumbnailCapturing: false,
  extraExcludeNames: [],
  releasedPaths: [],
  autoExcluded: null,
  ...overrides,
});

function controller(overrides: Partial<SharedContentsController> = {}): SharedContentsController {
  const sourcePath = overrides.preview?.status === "ready" ? overrides.preview.preview.sourcePath : null;
  const extraTarget = shareExtraTarget(sourcePath, overrides.items ?? []);
  return {
    sourcePath,
    extraExcludeNames: extraTarget === undefined ? [] : extraTarget.extraExcludeNames,
    setExtraExcludeNames: () => {},
    detection: overrides.preview?.status === "ready" ? overrides.preview.preview.dangerous : null,
    releasedPaths: extraTarget === undefined ? [] : extraTarget.releasedPaths,
    setReleasedPaths: () => {},
    items: [],
    loading: false,
    failed: false,
    activeId: null,
    error: undefined,
    submitting: false,
    preview: { status: "loading" },
    share: async () => {},
    update: async () => {},
    reload: async () => {},
    ...overrides,
  };
}

function readyPreview(sourcePath: string): SharedContentPreviewResponse {
  return {
    sourcePath,
    entries: 2,
    bytes: 20,
    files: [{ name: "index.html", size: 20 }],
    truncated: false,
    links: [],
    linksTruncated: false,
    oversizeFiles: [],
    oversizeTruncated: false,
    hasIndexHtml: true,
    skipped: [],
    excludeNames: [],
    commonExcludeNames: [],
    extraExcludeNames: [],
    dangerous: { checked: true, files: [], truncated: false, released: [] },
    limited: false,
    problems: [],
  };
}

function render(
  share: SharedContentsController,
  target: { directory: string; defaultName: string; shareId?: string } = { directory: "dist", defaultName: "" },
  runBlockedReason?: string,
): string {
  return renderToStaticMarkup(
    createElement(ShareContentDialogView, {
      target,
      share,
      ...(runBlockedReason === undefined ? {} : { runBlockedReason }),
      onClose: () => {},
      onOpenSharingSettings: () => {},
    }),
  );
}

function actionTag(html: string, label: string): string {
  const button = html
    .match(/<button[^>]*>[\s\S]*?<\/button>/g)
    ?.find((markup) => markup.replace(/<[^>]*>/g, "").trim() === label);
  assert.ok(button, `${label} ボタンが無い`);
  return button.slice(0, button.indexOf(">") + 1);
}

/** ヘッダーの閉じる (X)。文字を持たないので読み上げ名で引く */
function closeButtonTag(html: string): string {
  const tag = html.match(/<button[^>]*aria-label="閉じる"[^>]*>/)?.[0];
  assert.ok(tag, "ヘッダーの閉じるが無い");
  return tag;
}

/** ボタンの有無。無いことを固定するときに使う（`actionTag` は無ければ落ちる） */
function hasAction(html: string, label: string): boolean {
  return (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).some(
    (markup) => markup.replace(/<[^>]*>/g, "").trim() === label,
  );
}

/** 初期表示の「公開」タブだけを取り出す（「共有物」タブの行も同じ URL を出すため） */
function publishTab(html: string): string {
  const at = html.indexOf('<div hidden=""');
  return at === -1 ? html : html.slice(0, at);
}

/** ボタンの `disabled` 属性。className の `disabled:` と取り違えないよう属性として見る */
function isDisabled(tag: string): boolean {
  return / disabled(?:=""|\s|>)/.test(tag);
}

/** `role="tab"` のボタンを出現順に取り出す。切替の状態遷移は SSR では観測できないので、描画された契約だけを見る */
function tabs(html: string): { tag: string; label: string }[] {
  return (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).flatMap((markup) => {
    const tag = markup.slice(0, markup.indexOf(">") + 1);
    if (!tag.includes('role="tab"')) return [];
    return [{ tag, label: markup.replace(/<[^>]*>/g, "").trim() }];
  });
}

test("確認: 公開対象の path と 4 つの条件を出し、確定 URL と結果の操作は出さない", () => {
  const html = render(controller());
  assert.match(html, />共有</);
  assert.match(html, /公開するディレクトリ/);
  assert.ok(html.includes(">dist<"), "公開対象のパスを出す");
  for (const note of SHARE_CONFIRM_NOTES) {
    assert.ok(html.includes(note), `確認の条件が抜けている: ${note}`);
  }
  assert.equal(html.includes("workers.dev/"), false, "確認画面に確定 URL を出さない");
  assert.equal(html.includes("URL をコピー"), false);
  assert.equal(html.includes(">開く<"), false);
  assert.equal(hasAction(html, "QR コード"), false);
  assert.ok(actionTag(html, "共有する"), "確定するボタンが無い");
  assert.equal(actionTag(html, "共有する").includes("disabled"), false);
  assert.ok(actionTag(html, "キャンセル"));
  assert.match(html, /この会話の共有物はまだありません。/);
});

// What: 初期のタブは「公開」で、2 つ目は件数を添えたラベルで未選択（切替・フォーカスはブラウザ受入）
test("タブ: 初期は「公開」が選択され、2 つ目は件数を添えた「共有物（N）」で未選択", () => {
  const empty = tabs(render(controller()));
  assert.deepEqual(
    empty.map((tab) => tab.label),
    ["公開", "共有物（0）"],
  );
  assert.match(empty[0].tag, /aria-selected="true"/);
  assert.match(empty[1].tag, /aria-selected="false"/);
  assert.ok(empty[0].tag.includes("tab-item-active"));
  assert.equal(isDisabled(empty[1].tag), false, "受付前は 2 つ目のタブを選べる");
  const many = tabs(render(controller({ items: [item({ id: "a" }), item({ id: "b" })] })));
  assert.equal(many[1].label, "共有物（2）");
});

// What: 確認の 4 行は既定で畳んだ <details> の中に残し、summary だけで要点が読める
test("注意: 既定で畳んだ details に入れ、summary の 1 行だけで要点が読める", () => {
  const html = render(controller());
  const details = html.match(/<details[^>]*>/);
  assert.ok(details, "注意は details に入れる");
  assert.equal(/\sopen(?:=|\s|>)/.test(details[0]), false, "既定は畳んだ状態");
  assert.ok(html.includes(SHARE_CONFIRM_SUMMARY), "summary の 1 行を出す");
  const notesAt = html.indexOf(SHARE_CONFIRM_NOTES[0]);
  assert.ok(notesAt > html.indexOf("<details"), "4 行は畳んだ中に置く");
  for (const note of SHARE_CONFIRM_NOTES) assert.ok(html.includes(note), `確認の条件が抜けている: ${note}`);
});

// What: 受付後は切り替えられないタブ行を出さず、確定のボタンも出さない
test("受付後: タブ行と確定のボタンを出さず、公開対象と結果を出す", () => {
  for (const share of [
    controller({ submitting: true }),
    controller({ items: [item()], activeId: "abc123" }),
    controller({ items: [item({ status: "published", publishedAt: PUBLISHED_AT })], activeId: "abc123" }),
  ]) {
    const html = render(share);
    assert.deepEqual(tabs(html), [], "受付後はタブを描画しない");
    assert.equal(html.includes('role="tablist"'), false, "空のタブ行を残さない");
    assert.ok(html.includes(">dist<"), "公開対象のパスは受付後も残す");
    assert.equal(html.includes(">共有する<"), false);
    assert.equal(html.includes(">キャンセル<"), false);
  }
});

// What: 受付後だけ管理面へのボタンを出し、確定前の確認画面には出さない
// (停止・削除・改名はこのダイアログに置かず、設定 → 共有 の一覧へ渡す)
test("管理: 受付後に「共有物を管理」を出し、確認画面と受付中には出さない", () => {
  assert.equal(hasAction(render(controller()), "共有物を管理"), false, "確認画面には出さない");
  assert.equal(hasAction(render(controller({ submitting: true })), "共有物を管理"), false, "受付中はまだ出さない");
  for (const share of [
    controller({ items: [item()], activeId: "abc123" }),
    controller({ items: [item({ status: "published", publishedAt: PUBLISHED_AT })], activeId: "abc123" }),
    // 一覧がまだ追いついていない受付直後でも、管理面へは逃がせる
    controller({ items: [], activeId: "abc123" }),
  ]) {
    const html = render(share);
    assert.ok(hasAction(html, "共有物を管理"), "管理面へのボタンが無い");
    assert.equal(isDisabled(actionTag(html, "共有物を管理")), false);
  }
});

// What: 2 つ目の面は初期表示では隠れているが、一覧・空・取得中・取得失敗の文言は今までどおり描く
test("タブ 2: 一覧・空・取得中・取得失敗の文言を、隠した面に今までどおり出す", () => {
  // 切り替えない面だけを hidden で隠す (公開の面は初期表示でそのまま見える)
  const hiddenPanel = (html: string) => {
    const at = html.indexOf('<div hidden=""');
    assert.notEqual(at, -1, "切り替えていない面を hidden で隠す");
    assert.ok(at > html.indexOf("公開される内容"), "隠すのは一覧の面");
    return at;
  };

  const empty = render(controller());
  assert.equal((empty.match(/<div hidden=""/g) ?? []).length, 1, "隠す面は 1 つだけ");
  assert.ok(empty.indexOf("この会話の共有物はまだありません。") > hiddenPanel(empty));

  const loading = render(controller({ loading: true }));
  assert.ok(loading.indexOf("この会話の共有物") > hiddenPanel(loading));
  assert.equal(loading.includes("この会話の共有物はまだありません。"), false, "取得中は空と言わない");

  const failed = render(controller({ failed: true }));
  assert.ok(failed.indexOf("共有物の一覧を取得できませんでした。") > hiddenPanel(failed));

  const listed = render(controller({ items: [item({ status: "published", publishedAt: PUBLISHED_AT })] }));
  assert.ok(listed.indexOf(">abc123<") > hiddenPanel(listed));
});

// 表示名は作成時にだけ決める。空欄は送らず、サーバーが basename (root はセッション ID) へ落とす。
// 公開 URL は script 名 (共有物 id 由来) で決まるため、名前を変えても URL は変わらない。
test("表示名: セッションタイトルを既定にし、最大長と「URL は変わらない」を出す", () => {
  const html = render(controller(), { directory: "dist", defaultName: "見積デモ" });
  assert.ok(html.includes('value="見積デモ"'), "セッションタイトルが既定値になっていない");
  assert.ok(
    html.includes(`maxLength="${SHARE_NAME_MAX_LENGTH}"`) || html.includes(`maxlength="${SHARE_NAME_MAX_LENGTH}"`),
  );
  assert.match(html, /表示名です。公開 URL は変わりません/);
  // タイトルが空なら入力欄も空 (プレースホルダはサーバーの既定を示す)
  const empty = render(controller(), { directory: "dist", defaultName: "" });
  assert.ok(empty.includes('value=""'));
  // 送信の本文: 空欄は name を送らず、root の "." はそのまま届く
  assert.deepEqual(sharedContentCreateBody({ sessionId: "s1", directory: ".", name: "" }), {
    sessionId: "s1",
    directory: ".",
  });
  assert.deepEqual(sharedContentCreateBody({ sessionId: "s1", directory: ".", name: "  ルート  " }), {
    sessionId: "s1",
    directory: ".",
    name: "ルート",
  });
});

// What: 同じ公開元の生きた共有物があれば、主操作を更新にして同一 URL を出し、新規作成を副次へ下げる
// (更新では表示名を変えない。確認画面は確定 URL を出さない条件ではなく更新先 URL を出す)
test("更新（公開済み）: 主操作が「更新する」になり、更新先 URL と文言を出して新規作成を副次にする", () => {
  const published = item({ status: "published", publishedAt: PUBLISHED_AT });
  const html = render(
    controller({ items: [published], preview: { status: "ready", preview: readyPreview("projects/app/dist") } }),
  );
  assert.ok(actionTag(html, "更新する"), "主操作が更新になっていない");
  assert.equal(actionTag(html, "更新する").includes("disabled"), false);
  assert.equal(hasAction(html, "共有する"), false, "既存があるときの主操作は更新だけ");
  // 「共有物」タブの行も URL を出すので、確認画面としては「公開」タブだけを見る
  const publish = publishTab(html);
  assert.ok(publish.includes(SHARE_UPDATE_NOTE_LIVE));
  assert.ok(publish.includes(URL_PUBLISHED), "更新先の URL を出す");
  assert.equal(publish.includes("URL をコピー"), false, "開く / コピーは確認画面に出さない");
  assert.equal(publish.includes(">開く<"), false);
  // 新規作成は副次。押す前に Worker が増えることを 1 行で示す
  assert.ok(actionTag(html, "新しく共有"));
  assert.ok(html.includes(SHARE_CREATE_SECONDARY_NOTE));
  // 表示名は更新で変えられない
  assert.ok(html.includes(SHARE_NAME_LOCKED_NOTE));
  assert.equal(html.includes("未入力ならディレクトリ名"), false, "更新では表示名の入力欄を出さない");
  // 確認の注意は経路で入れ替える (確定 URL を出さないのは新規作成の条件)
  for (const note of SHARE_UPDATE_CONFIRM_NOTES) assert.ok(html.includes(note), note);
  assert.equal(html.includes(SHARE_CONFIRM_NOTES[2]), false);
  assert.ok(html.includes(SHARE_CONFIRM_SUMMARY));
  // 判定はプレビューの sourcePath。別の公開元なら新規作成のまま
  assert.equal(sharedContentWithSourcePath(null, [published]), undefined, "プレビュー未取得中は判定しない");
  assert.equal(sharedContentWithSourcePath("projects/app/dist", [published])?.id, published.id);
  assert.equal(sharedContentWithSourcePath("projects/app/site", [published]), undefined);
});

// What: 停止中・未デプロイ・failed のときも、状態に合わせて更新で何が起きるかを出して同じ URL を示す
test("更新（停止中）: 停止中からの更新で公開することを示し、URL を出す", () => {
  const html = render(
    controller({
      items: [item({ status: "stopped", publishedAt: PUBLISHED_AT })],
      preview: { status: "ready", preview: readyPreview("projects/app/dist") },
    }),
  );
  assert.ok(html.includes(SHARE_UPDATE_NOTE_STOPPED));
  assert.ok(publishTab(html).includes(URL_PUBLISHED));
  assert.ok(actionTag(html, "更新する"));
  assert.equal(html.includes(SHARE_UPDATE_NOTE_LIVE), false);
});

test("更新（未デプロイ / failed）: 前回の公開が未完了であることと、更新で同じ URL へ戻せることを出す", () => {
  const undeployed = [
    item({ status: "published", publishedAt: null, lastError: "Worker の作成に失敗しました" }),
    item({ status: "stopped", publishedAt: null }),
    item({ status: "failed", lastError: "index.html がありません" }),
  ];
  for (const existing of undeployed) {
    const html = render(
      controller({ items: [existing], preview: { status: "ready", preview: readyPreview("projects/app/dist") } }),
    );
    assert.ok(html.includes(SHARE_UPDATE_NOTE_INCOMPLETE), existing.status);
    const publish = publishTab(html);
    assert.ok(publish.includes(URL_PUBLISHED), `${existing.status}: 更新先の URL を出す`);
    assert.ok(actionTag(html, "更新する"), existing.status);
    assert.equal(html.includes(SHARE_UPDATE_NOTE_LIVE), false);
    // 未デプロイの行でも、確認画面には開く / コピーを出さない (押しても 404 になる)
    assert.equal(publish.includes("URL をコピー"), false);
    assert.equal(publish.includes(">開く<"), false);
  }
});

// What: 実行中は主操作（と副次の新規作成）を押せず、実行が終わってから共有する理由を出す
test("実行中: 主操作と副次を押せず、理由を出す（開いた後に run が始まるケース）", () => {
  const html = render(
    controller({
      items: [item({ status: "published", publishedAt: PUBLISHED_AT })],
      preview: { status: "ready", preview: readyPreview("projects/app/dist") },
    }),
    { directory: "dist", defaultName: "" },
    SHARE_RUNNING_NOTE,
  );
  assert.ok(html.includes(SHARE_RUNNING_NOTE), "押せない理由が抜けている");
  assert.equal(isDisabled(actionTag(html, "更新する")), true);
  assert.equal(isDisabled(actionTag(html, "新しく共有")), true);
  // 取り消しは塞がない (理由を読んで閉じられる)
  assert.equal(isDisabled(actionTag(html, "キャンセル")), false);

  // 新規の面でも同じ (共有するを押せない)
  const created = render(controller(), { directory: "dist", defaultName: "" }, SHARE_RUNNING_NOTE);
  assert.ok(created.includes(SHARE_RUNNING_NOTE));
  assert.equal(isDisabled(actionTag(created, "共有する")), true);

  // 理由が無ければ従来どおり押せる
  const free = render(controller());
  assert.equal(isDisabled(actionTag(free, "共有する")), false);
});

// What: 同じ公開元が公開中の間は主操作を出さず、理由だけを出す (押す前の再送を塞ぐ)
test("公開中: 主操作を出さず、公開処理中である理由を出す", () => {
  const html = render(
    controller({ items: [item()], preview: { status: "ready", preview: readyPreview("projects/app/dist") } }),
  );
  assert.ok(html.includes(SHARE_PUBLISHING_NOTE));
  assert.equal(hasAction(html, "更新する"), false);
  assert.equal(hasAction(html, "共有する"), false);
  assert.equal(hasAction(html, "新しく共有"), false, "公開中は Worker を増やす導線も出さない");
  assert.ok(actionTag(html, "キャンセル"));
  // 同じ公開元が複数あるときも、一覧の先頭が公開済みなら通さない (一覧は作成日時降順)
  const mixed = render(
    controller({
      items: [
        item({ id: "new", status: "published", publishedAt: PUBLISHED_AT, createdAt: 2 }),
        item({ id: "old", createdAt: 1 }),
      ],
      preview: { status: "ready", preview: readyPreview("projects/app/dist") },
    }),
  );
  assert.ok(mixed.includes(SHARE_PUBLISHING_NOTE));
  assert.equal(hasAction(mixed, "更新する"), false);
  // 別の公開元なら今までどおり作れる
  const other = render(
    controller({ items: [item()], preview: { status: "ready", preview: readyPreview("projects/app/site") } }),
  );
  assert.equal(actionTag(other, "共有する").includes("disabled"), false);
});

// What: プレビューが失敗したら更新の対象を特定できないので新規のみにし、断定しない案内だけを出す
test("プレビュー失敗: 新規のみに戻し、断定しない案内を出す（共有済みと言い切らない）", () => {
  const published = item({ status: "published", publishedAt: PUBLISHED_AT });
  const html = render(
    controller({ items: [published], preview: { status: "failed", message: "公開するディレクトリが見つかりません" } }),
  );
  assert.ok(actionTag(html, "共有する"));
  assert.ok(html.includes(SHARE_PREVIEW_FAILED_UPDATE_HINT));
  assert.equal(html.includes("共有済み"), false, "見えていない公開元で共有済みと言わない");
  assert.equal(html.includes(SHARE_NAME_LOCKED_NOTE), false);
  for (const note of SHARE_CONFIRM_NOTES) assert.ok(html.includes(note), note);
});

test("受付直後: 一覧に active がまだ無い間も、閉じても公開が続く案内を出す", () => {
  // 202 の後、一覧の GET が遅延・失敗して items に active が無くても、公開が終わったと決めつけない
  const html = render(controller({ activeId: "abc123" }));
  assert.ok(html.includes(SHARE_CLOSE_HINT));
});

// 閉じるは X だけ。文字を置かず、読み上げ名と hover の補助で意味を伝える
test("ヘッダーの閉じるは X だけで、文字ラベルを置かない", () => {
  const html = render(controller());
  assert.ok(closeButtonTag(html).includes('title="閉じる"'));
  assert.equal(hasAction(html, "閉じる"), false, "文字ラベルの閉じるを置かない");
  assert.equal(actionTag(html, "キャンセル").includes("disabled"), false);
});

// 閉じるは塞がない (公開はサーバー側で続く)。ただし閉じたことでキャンセルされたと誤解させない
test("受付中: 共有するを押せず、公開を受け付けたことを知らせる", () => {
  const html = render(controller({ submitting: true }));
  assert.match(html, /公開を受け付けています/);
  assert.ok(html.includes(SHARE_CLOSE_HINT));
  assert.equal(closeButtonTag(html).includes('disabled="'), false);
  // 受付中は確定のボタンごと出さない (二重送信の経路を作らない)
  assert.equal(html.includes(">共有する<"), false);
  // 受付した後は確認の条件を出さない (同じディレクトリを二重に公開しない)
  assert.equal(html.includes(SHARE_CONFIRM_NOTES[0]), false);
});

test("公開中: 状態だけを出し、開く / コピーはまだ出さず、閉じても公開が続くことを示す", () => {
  const html = render(controller({ items: [item()], activeId: "abc123" }));
  assert.match(html, /公開中/);
  assert.ok(html.includes("共有 ID: "));
  assert.ok(html.includes(SHARE_CLOSE_HINT));
  assert.equal(closeButtonTag(html).includes('disabled="'), false);
  assert.equal(html.includes("URL をコピー"), false);
  assert.equal(html.includes(">開く<"), false);
});

test("完了・失敗: 閉じても公開が続く案内は出さない", () => {
  const finished = [
    item({ status: "published", publishedAt: PUBLISHED_AT }),
    item({ status: "failed", publicUrl: null, lastError: "失敗" }),
  ];
  for (const active of finished) {
    const html = render(controller({ items: [active], activeId: "abc123" }));
    assert.equal(html.includes(SHARE_CLOSE_HINT), false);
  }
});

test("完了: URL と共有 ID と 開く / QR コード / URL をコピー を結果に出す", () => {
  const html = render(
    controller({ items: [item({ status: "published", publishedAt: PUBLISHED_AT })], activeId: "abc123" }),
  );
  assert.match(html, /公開済み/);
  assert.ok(html.includes("https://u7s-abc123.demo.workers.dev/"), "確定 URL を出す");
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`));
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noreferrer noopener"/);
  assert.ok(hasAction(html, "QR コード"));
  assert.ok(actionTag(html, "URL をコピー"));
  assert.ok(html.includes(">abc123<"), "共有 ID を出す");
  // 受付した 1 件は結果に出すので、同じ URL とボタンを一覧にも並べない
  assert.equal((html.match(/URL をコピー/g) ?? []).length, 1);
  assert.equal((html.match(/>開く</g) ?? []).length, 1);
  assert.equal((html.match(/>QR コード</g) ?? []).length, 1);
});

// What: QR は開く / コピーと同じ条件（公開済みで実体のある URL）だけに出し、閉じた状態ではダイアログを描かない
test("QR コード: 公開済みで実体のある URL のときだけ、結果と一覧の行の両方に出す", () => {
  const hidden: [string, SharedContentResponse][] = [
    ["公開中", item({ status: "publishing" })],
    ["停止中", item({ status: "stopped", publishedAt: PUBLISHED_AT })],
    ["失敗", item({ status: "failed", publicUrl: null, lastError: "失敗" })],
    ["未デプロイ", item({ status: "published", lastError: "未デプロイ" })],
    ["URL 無し", item({ status: "published", publishedAt: PUBLISHED_AT, publicUrl: null })],
  ];
  for (const [label, target] of hidden) {
    // 結果（activeId が対象）と一覧の行（activeId なし）の両方で出さない
    for (const activeId of [target.id, null]) {
      const html = render(controller({ items: [target], activeId }));
      assert.equal(hasAction(html, "QR コード"), false, `${label}: QR を出さない`);
    }
  }
  // 公開済みで実体があれば、結果と一覧のどちらでも出す。閉じた状態ではダイアログを描かない
  const live = item({ status: "published", publishedAt: PUBLISHED_AT });
  for (const activeId of [live.id, null]) {
    const html = render(controller({ items: [live], activeId }));
    assert.ok(hasAction(html, "QR コード"), `${String(activeId)}: QR を出す`);
    assert.equal(html.includes("公開 URL の QR コード"), false);
  }
});

test("一覧: 受付した 1 件を除いた他の共有物を並べ、共有 ID も出す", () => {
  const other = item({ id: "def456", name: "site", status: "published", publishedAt: PUBLISHED_AT });
  const html = render(
    controller({ items: [item({ status: "published", publishedAt: PUBLISHED_AT }), other], activeId: "abc123" }),
  );
  assert.match(html, /この会話の共有物/);
  assert.match(html, />site</, "他の共有物を一覧に出す");
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`), "他の共有物の URL も出す");
  assert.ok(html.includes(">def456<"), "一覧の共有物にも共有 ID を出す");
  // 一覧の行にも QR の導線を出す (結果の 1 件 + 一覧の 1 件)
  assert.equal((html.match(/>QR コード</g) ?? []).length, 2);
});

test("再オープン: 受付していない状態でも一覧の各共有物に共有 ID と URL を出す", () => {
  const published = item({ status: "published", publishedAt: PUBLISHED_AT });
  // failed は URL が無く、同じディレクトリの再公開では名前が重なる。ID が無いと見分けられない
  const failed = item({ id: "def456", status: "failed", publicUrl: null, lastError: "index.html がありません" });
  const html = render(controller({ items: [published, failed] }));
  assert.equal((html.match(/共有 ID: /g) ?? []).length, 2, "一覧の全件に共有 ID を出す");
  assert.ok(html.includes(">abc123<"));
  assert.ok(html.includes(">def456<"));
  assert.ok(html.includes(`href="${URL_PUBLISHED}"`), "公開済みの URL は開き直しでも出す");
  assert.match(html, /公開できませんでした/);
});

test("失敗: BFF の固定文言だけを出し、URL も生の応答も出さない", () => {
  const html = render(
    controller({
      items: [item({ status: "failed", publicUrl: null, lastError: "公開するディレクトリに index.html がありません" })],
      activeId: "abc123",
    }),
  );
  assert.match(html, /公開できませんでした/);
  assert.match(html, /公開するディレクトリに index.html がありません/);
  assert.equal(html.includes("workers.dev/"), false);
  assert.equal(html.includes("URL をコピー"), false);
});

// deployment が一度も成功していない行は、status が published / stopped でも外部に実体が無い。
// 「公開済み」と言わず、URL・開く・コピーを出さずに更新へ案内する（理由は表示だけに使う）
test("未デプロイ: 要更新として URL と 開く / コピー を出さず、lastError は別行で添える", () => {
  for (const status of ["published", "stopped"] as const) {
    const html = render(
      controller({
        items: [item({ status, lastError: "Worker の作成に失敗しました" })],
      }),
    );
    assert.match(html, /要更新/, status);
    assert.ok(html.includes(SHARED_CONTENT_UNDEPLOYED_NOTE), `${status}: 更新への案内が無い`);
    assert.equal(html.includes("workers.dev/"), false, `${status}: URL を出さない`);
    assert.equal(html.includes("URL をコピー"), false, `${status}: コピーを出さない`);
    assert.equal(html.includes(">開く<"), false, `${status}: 開くを出さない`);
    assert.equal(html.includes("公開済み"), false, `${status}: 公開済みと言わない`);
    assert.match(html, /Worker の作成に失敗しました/, status);
  }
});

test("停止中（公開実績あり）: 停止中として出し、URL のコピーと開くは出さない", () => {
  const html = render(controller({ items: [item({ status: "stopped", publishedAt: PUBLISHED_AT })] }));
  assert.match(html, /停止中/);
  assert.equal(html.includes("公開済み"), false);
  assert.equal(html.includes("URL をコピー"), false);
  assert.equal(html.includes(">開く<"), false);
  assert.equal(html.includes(">QR コード<"), false);
});

test("受付の拒否: サーバーの文言 (資格情報の未登録) をそのまま出し、一覧は残す", () => {
  const html = render(
    controller({
      items: [item({ status: "published", publishedAt: PUBLISHED_AT })],
      error: "Cloudflare の資格情報が未登録です。設定 → 共有 → 接続 で登録してください",
    }),
  );
  assert.match(html, /role="alert"/);
  assert.match(html, /設定 → 共有 → 接続 で登録してください/);
  assert.match(html, /公開済み/, "受付の失敗で一覧を消さない");
  assert.ok(actionTag(html, "共有する"), "未登録の案内後も再試行できる");
});

test("一覧の取得失敗: 空と区別して理由を出し、共有するは押せるままにする", () => {
  const html = render(controller({ failed: true }));
  assert.match(html, /共有物の一覧を取得できませんでした。/);
  assert.equal(html.includes("共有物はまだありません"), false);
  assert.equal(actionTag(html, "共有する").includes("disabled"), false);
});

// プレビューは補助。取得できなくても公開の確定を塞がないことを、ボタンの状態で固定する
test("プレビュー取得中: 確認中を示し、公開の操作は行える", () => {
  const html = render(controller());
  assert.match(html, /公開される内容/);
  assert.match(html, /確認しています/);
  assert.equal(actionTag(html, "共有する").includes("disabled"), false);
});

test("プレビュー失敗: 文言をそのまま出し、共有はできると添えて公開を塞がない", () => {
  const html = render(controller({ preview: { status: "failed", message: "公開するディレクトリが見つかりません" } }));
  assert.match(html, /公開するディレクトリが見つかりません/);
  assert.match(html, /プレビューは取得できませんでしたが、共有はできます。/);
  assert.equal(actionTag(html, "共有する").includes("disabled"), false);
});

test("プレビュー: 件数（ディレクトリを含む）・合計サイズ・一覧・問題を出し、ファイル数とは書かない", () => {
  const html = render(
    controller({
      preview: {
        status: "ready",
        preview: {
          sourcePath: "projects/app/dist",
          entries: 1200,
          bytes: 2048,
          files: [
            { name: "index.html", size: 512 },
            { name: "assets/app.js", size: 1536 },
          ],
          truncated: false,
          links: [],
          linksTruncated: false,
          oversizeFiles: [],
          oversizeTruncated: false,
          hasIndexHtml: true,
          skipped: [],
          excludeNames: [],
          commonExcludeNames: [],
          extraExcludeNames: [],
          dangerous: { checked: true, files: [], truncated: false, released: [] },
          limited: false,
          problems: [],
        },
      },
    }),
  );
  assert.match(html, /1,200 件（ディレクトリを含む）、合計 2 KB/);
  assert.match(html, /index\.html/);
  assert.match(html, /assets\/app\.js/);
  assert.equal(html.includes("ファイル数"), false, "件数はディレクトリも数える");
  assert.match(html, /公開されるものは公開時に検証し直します/);
});

test("プレビュー: 問題と、公開されないもの・打ち切りを出す", () => {
  const html = render(
    controller({
      preview: {
        status: "ready",
        preview: {
          sourcePath: "projects/app/dist",
          entries: 900,
          bytes: 10,
          files: [{ name: "app.js", size: 10 }],
          truncated: true,
          links: ["secret-link.txt"],
          linksTruncated: false,
          oversizeFiles: ["video.mp4"],
          oversizeTruncated: false,
          hasIndexHtml: false,
          skipped: [],
          excludeNames: [],
          commonExcludeNames: [],
          extraExcludeNames: [],
          dangerous: { checked: true, files: [], truncated: false, released: [] },
          limited: false,
          problems: ["公開するディレクトリに index.html がありません"],
        },
      },
    }),
  );
  assert.match(html, /公開するディレクトリに index\.html がありません/);
  assert.match(html, /symlink など公開されないもの: secret-link\.txt/);
  assert.match(html, /一覧は先頭 1 件までしか取得できていません。/);
});

test("プレビュー: 上限超過 (limited) は件数と index.html の有無を出さず、問題だけを出す", () => {
  const html = render(
    controller({
      preview: {
        status: "ready",
        preview: {
          sourcePath: "projects/app/dist",
          entries: null,
          bytes: null,
          files: [],
          truncated: false,
          links: [],
          linksTruncated: false,
          oversizeFiles: [],
          oversizeTruncated: false,
          hasIndexHtml: null,
          skipped: [],
          excludeNames: [],
          commonExcludeNames: [],
          extraExcludeNames: [],
          dangerous: { checked: true, files: [], truncated: false, released: [] },
          limited: true,
          problems: ["公開するファイルが多すぎます（最大 10,000 件）"],
        },
      },
    }),
  );
  assert.match(html, /公開するファイルが多すぎます（最大 10,000 件）/);
  assert.match(html, /上限を超えているため、一覧と index\.html の有無を確認できませんでした。/);
  assert.equal(html.includes("index.html がありません"), false, "判定できない不在を出さない");
  assert.equal(actionTag(html, "共有する").includes("disabled"), false);
});

// 除外は「何件の設定か」と「実際に落ちた名前」を出す。件数だけでは、設定したのに効いていない場合を見分けられない
test("プレビュー: 除外の件数（設定 → 共有 → 公開の除外）と、実際に落ちた名前を出す", () => {
  const html = render(
    controller({
      preview: {
        status: "ready",
        preview: {
          sourcePath: "projects/app/dist",
          entries: 3,
          bytes: 30,
          files: [{ name: "index.html", size: 30 }],
          truncated: false,
          links: [],
          linksTruncated: false,
          oversizeFiles: [],
          oversizeTruncated: false,
          hasIndexHtml: true,
          skipped: ["AGENTS.md", ".env"],
          excludeNames: ["AGENTS.md", ".env", "README.md"],
          commonExcludeNames: ["AGENTS.md", ".env", "README.md"],
          extraExcludeNames: [],
          dangerous: { checked: true, files: [], truncated: false, released: [] },
          limited: false,
          problems: [],
        },
      },
    }),
  );
  assert.match(html, /共通の除外 3 件（設定 → 共有 → 公開の除外）/);
  assert.match(html, /除外した名前（共通）: AGENTS\.md, \.env/);
});

const updatable = (overrides: Partial<SharedContentResponse> = {}) =>
  controller({
    items: [item({ status: "published", publishedAt: PUBLISHED_AT, ...overrides })],
    preview: { status: "ready", preview: readyPreview("projects/app/dist") },
  });

test("この公開物の除外: 更新先の保存値を並べ、押せる状態のままにする", () => {
  const html = render(updatable({ extraExcludeNames: ["notes.md"] }));
  assert.match(html, /aria-label="notes\.md をこの公開物の除外から外す"/);
  assert.equal(isDisabled(actionTag(html, "更新する")), false);
});

// What: 読めない保存値を「追加なし」に見せない。設定し直すまで、更新も新規作成も押せない
test("この公開物の除外: 保存値が壊れているときは、設定し直すまで公開もプレビューも出さない", () => {
  const html = render(updatable({ extraExcludeNames: null }));
  assert.ok(html.includes(SHARE_EXTRA_BROKEN_NOTE));
  assert.ok(actionTag(html, "除外を設定し直す"));
  assert.equal(html.includes("公開される内容"), false);
  assert.equal(isDisabled(actionTag(html, "更新する")), true);
  assert.equal(isDisabled(actionTag(html, "新しく共有")), true);
});

test("この公開物の除外: 更新先が決まる前は、既存の共有物がある会話だけ公開を止める", () => {
  const items = [item({ status: "published", publishedAt: PUBLISHED_AT })];
  const pending = render(controller({ items }));
  assert.equal(isDisabled(actionTag(pending, "共有する")), true);
  assert.ok(pending.includes(SHARE_EXTRA_RESOLVING_NOTE));
  // プレビューの失敗は公開を塞がない
  const failed = render(controller({ items, preview: { status: "failed", message: "取得できません" } }));
  assert.equal(isDisabled(actionTag(failed, "共有する")), false);
});

const detected = (dangerous: Partial<SharedContentPreviewResponse["dangerous"]>) => ({
  status: "ready" as const,
  preview: {
    ...readyPreview("projects/app/dist"),
    dangerous: { checked: true, files: [], truncated: false, released: [], ...dangerous },
  },
});

test("危険なファイル: 除くファイルと解除済みを分け、1 件ずつ切り替えられる", () => {
  const share = updatable({
    releasedPaths: ["demo.key"],
    autoExcluded: { files: [], truncated: false, confirmed: true },
  });
  const preview = detected({
    files: [{ path: "docs/.env", reason: "env" }],
    released: [{ path: "demo.key", reason: "private-key" }],
  });
  const html = render({ ...share, preview, detection: preview.preview.dangerous });
  assert.match(html, /aria-label="docs\/\.env の除外を解除して公開に含める"/);
  assert.match(html, /aria-label="demo\.key の解除をやめて公開から除く"/);
  assert.equal(html.includes(SHARE_DANGEROUS_LIVE_NOTE), false);
  assert.equal(isDisabled(actionTag(html, "更新する")), false);
});

test("危険なファイル: 見つからないことと、確認できていないことを区別する", () => {
  const none = render(controller({ preview: detected({}) }));
  assert.ok(none.includes(SHARE_DANGEROUS_NONE_NOTE));
  assert.equal(none.includes(SHARE_DANGEROUS_UNCHECKED_NOTE), false);
  for (const preview of [detected({ checked: false }), { status: "failed" as const, message: "取得できません" }]) {
    const html = render(controller({ preview }));
    assert.ok(html.includes(SHARE_DANGEROUS_UNCHECKED_NOTE), preview.status);
    assert.equal(html.includes(SHARE_DANGEROUS_NONE_NOTE), false, preview.status);
  }
});

test("危険なファイル: 検出より前の公開を更新するときは、公開物から消え得ることを出す", () => {
  const preview = detected({ files: [{ path: ".env", reason: "env" }] });
  const html = render({ ...updatable(), preview, detection: preview.preview.dangerous });
  assert.ok(html.includes(SHARE_DANGEROUS_LIVE_NOTE));
});

test("危険なファイル: 解除の保存値が壊れているときは、設定し直すまで公開できない", () => {
  const html = render(updatable({ releasedPaths: null }));
  assert.ok(html.includes(SHARE_RELEASED_BROKEN_NOTE));
  assert.ok(actionTag(html, "解除をやめて設定し直す"));
  assert.equal(html.includes("公開される内容"), false);
  assert.equal(isDisabled(actionTag(html, "更新する")), true);
  assert.equal(isDisabled(actionTag(html, "新しく共有")), true);
});

test("危険なファイル: 確認画面に出ていなかった自動除外も、完了後の結果に出す", () => {
  const done = item({
    status: "published",
    publishedAt: PUBLISHED_AT,
    autoExcluded: { files: [{ path: "late/server.pem", reason: "private-key" }], truncated: false, confirmed: true },
  });
  const html = render(controller({ items: [done], activeId: done.id }));
  assert.match(html, /自動除外 1 件/);
  assert.ok(html.includes("late/server.pem"));
});

// What: 取り直しに失敗すると直前の検出 (該当なし) が残る。それを根拠に、公開中の版の注意まで消さない
test("危険なファイル: 検出が未確認の間は、公開中の版に残り得ることを出し続ける", () => {
  const share = updatable();
  const html = render({
    ...share,
    preview: { status: "failed", message: "取得できません" },
    detection: { checked: true, files: [], truncated: false, released: [] },
  });
  assert.ok(html.includes(SHARE_DANGEROUS_UNCHECKED_NOTE));
  assert.ok(html.includes(SHARE_DANGEROUS_LIVE_NOTE));
});

test("指定された更新先が消えていたら、選び直しを求めて公開の操作を出さない", () => {
  const items = [item({ id: "latest", status: "published", publishedAt: PUBLISHED_AT })];
  const preview = { status: "ready", preview: readyPreview("projects/app/dist") } as const;
  const target = { directory: "dist", defaultName: "", shareId: "gone" };
  const html = render(controller({ items, preview }), target);
  assert.ok(html.includes(SHARE_TARGET_MISSING_NOTE));
  for (const label of ["更新する", "共有する", "新しく共有"])
    assert.equal(html.includes(`${label}</button>`), false, label);

  const loading = render(controller({ loading: true, preview }), target);
  assert.equal(loading.includes(SHARE_TARGET_MISSING_NOTE), false, "一覧を読むまでは無いと言い切らない");
});
