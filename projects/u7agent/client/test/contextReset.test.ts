// 文脈のリセットの文言と状態タグ。DOM は使わず、利用者に見える言葉の契約だけを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTEXT_RESET_LABEL,
  contextTagOf,
  contextTagTitle,
  resetContextConfirmRequest,
} from "../src/lib/contextReset";

test("確認は履歴が残ることと作業フォルダのファイルが残ることを先に伝え、危険な操作の見た目にしない", () => {
  const request = resetContextConfirmRequest();

  assert.equal(request.kind, "confirm");
  assert.equal(request.confirmLabel, "リセットする");
  assert.equal(request.danger, undefined);
  assert.match((request.body ?? []).join(""), /画面に残ります/);
  assert.match((request.body ?? []).join(""), /作業フォルダのファイルはそのまま残ります/);
});

test("境界の文言は、上の会話がモデルへ渡らないことを言葉で示す", () => {
  assert.equal(CONTEXT_RESET_LABEL, "ここから新しい文脈（上の会話はモデルに渡りません）");
});

test("状態タグは要約済みと除外に加えて、文脈外を区別し、有効な発言には付けない", () => {
  assert.equal(contextTagOf("summarized"), "要約済み");
  assert.equal(contextTagOf("excluded"), "除外");
  assert.equal(contextTagOf("reset"), "文脈外");
  assert.equal(contextTagOf("active"), undefined);
  assert.equal(contextTagOf(undefined), undefined);
  assert.match(contextTagTitle("reset"), /要約も残りません/);
});
