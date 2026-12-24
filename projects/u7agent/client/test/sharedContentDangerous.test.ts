// 共有の危険ファイルの見せ方。解除の下書き、確認できていない検出の区別、失敗した更新の記録の読ませ方を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  shareDangerousRows,
  shareReleasedPaths,
  sharedContentAutoExcludedStale,
  sharedContentAutoExcludedSummary,
  sharedContentDangerousConfirmLines,
  sharedContentMayHoldDangerous,
  type ShareDetection,
} from "../src/lib/sharedContentDangerous";

const env = { path: ".env", reason: "env" } as const;
const key = { path: "a/demo.key", reason: "private-key" } as const;
const detection = (overrides: Partial<ShareDetection> = {}): ShareDetection => ({
  checked: true,
  files: [env, key],
  truncated: false,
  released: [],
  ...overrides,
});

test("解除: 編集していなければ保存値を使い、別の共有物への下書きは持ち込まない", () => {
  const saved = { id: "a", releasedPaths: ["x.key"] };
  assert.deepEqual(shareReleasedPaths(null, undefined), []);
  assert.deepEqual(shareReleasedPaths(null, saved), ["x.key"]);
  assert.deepEqual(shareReleasedPaths({ targetId: "a", paths: [] }, saved), []);
  for (const targetId of [null, "b"]) {
    assert.deepEqual(shareReleasedPaths({ targetId, paths: ["y.key"] }, saved), ["x.key"]);
  }
  assert.equal(shareReleasedPaths(null, { id: "a", releasedPaths: null }), null);
});

test("表示: 解除・取り消しのどの段階でも行の並びが変わらない", () => {
  const z = { path: "z.pem", reason: "private-key" } as const;
  const steps = [
    shareDangerousRows(detection({ files: [z, env, key] }), [], true),
    shareDangerousRows(detection({ files: [z, env, key] }), [key.path], false),
    shareDangerousRows(detection({ files: [z, env], released: [key] }), [key.path], true),
    shareDangerousRows(detection({ files: [z, env], released: [key] }), [], false),
  ];
  for (const rows of steps) {
    assert.deepEqual(
      rows.map((row) => row.path),
      [".env", "a/demo.key", "z.pem"],
      "次のクリックが別のファイルに当たらない",
    );
  }
  assert.deepEqual(
    steps.map((rows) => [rows[1].released, rows[1].present]),
    [
      [false, null],
      [true, null],
      [true, true],
      [false, null],
    ],
    "公開されるかは、検出し直すまで言い切らない",
  );
});

test("表示: 公開元に無い解除済みのパスも残し、未確認を「公開されない」と読ませない", () => {
  assert.deepEqual(shareDangerousRows(detection({ files: [] }), ["gone.pem"], true), [
    { path: "gone.pem", reason: null, released: true, present: false },
  ]);
  const unchecked = shareDangerousRows(detection({ checked: false, files: [] }), [key.path], true);
  assert.equal(unchecked[0].present, null);
});

test("記録: 無い・空・公開処理中は出さず、失敗した更新では配信中の版と違い得ると分かる", () => {
  const base = {
    status: "published" as const,
    autoExcluded: { files: [env], truncated: false, confirmed: true },
  };
  assert.match(sharedContentAutoExcludedSummary(base) ?? "", /自動除外 1 件$/);
  assert.match(
    sharedContentAutoExcludedSummary({ ...base, autoExcluded: { files: [env], truncated: true, confirmed: true } }) ??
      "",
    /1 件以上$/,
  );
  assert.equal(sharedContentAutoExcludedSummary({ ...base, autoExcluded: null }), null);
  assert.equal(
    sharedContentAutoExcludedSummary({ ...base, autoExcluded: { files: [], truncated: false, confirmed: true } }),
    null,
  );
  assert.equal(sharedContentAutoExcludedSummary({ ...base, status: "publishing" }), null);
  assert.equal(sharedContentAutoExcludedStale(base), false);
  const unconfirmed = { ...base, autoExcluded: { ...base.autoExcluded, confirmed: false } };
  assert.equal(sharedContentAutoExcludedStale(unconfirmed), true);
  assert.equal(sharedContentAutoExcludedStale({ ...unconfirmed, status: "failed" }), false);
});

test("公開中の版: 検出より前の公開と、結果が未確定の更新だけを「残っていることがある」とする", () => {
  const record = { files: [], truncated: false };
  const may = (
    autoExcluded: { files: []; truncated: boolean; confirmed: boolean } | null,
    publishedAt: number | null,
  ) => sharedContentMayHoldDangerous({ autoExcluded, publishedAt });
  assert.equal(may(null, 1), true);
  assert.equal(may({ ...record, files: [], confirmed: false }, 1), true);
  assert.equal(may({ ...record, files: [], confirmed: true }, 1), false);
  assert.equal(may(null, null), false, "公開したことが無ければ残りようがない");
});

test("更新の確認: 検出より前の公開には消え得ることを、解除があればパスを出す", () => {
  const before = sharedContentDangerousConfirmLines({ releasedPaths: [], autoExcluded: null, publishedAt: 1 });
  assert.match(before.join(), /公開物から消えます/);
  const after = sharedContentDangerousConfirmLines({
    releasedPaths: Array.from({ length: 7 }, (_, index) => `${index}.key`),
    autoExcluded: { files: [], truncated: false, confirmed: true },
    publishedAt: 1,
  });
  assert.doesNotMatch(after.join(), /公開物から消えます/);
  assert.match(after.join(), /0\.key, 1\.key, 2\.key, 3\.key, 4\.key ほか 2 件/);
});
