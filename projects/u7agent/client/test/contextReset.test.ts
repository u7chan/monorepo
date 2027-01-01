// 文脈のリセットの文言と状態タグ。DOM は使わず、利用者に見える言葉の契約だけを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTEXT_RESET_LABEL,
  contextTagOf,
  contextTagTitle,
  resetContextConfirmRequest,
} from "../src/lib/contextReset";

test("確認は履歴・要約・課金・取り消し・ファイルと添付の扱いを実行の前に伝え、危険な操作の見た目にしない", () => {
  const request = resetContextConfirmRequest();
  const body = (request.body ?? []).join("");

  assert.equal(request.kind, "confirm");
  assert.equal(request.confirmLabel, "クリアする");
  assert.equal(request.danger, undefined);
  assert.match(body, /画面に残ります/);
  assert.match(body, /圧縮した要約も渡さなくなります/);
  assert.match(body, /モデルの利用は発生しません/);
  assert.match(body, /元に戻す操作はありません/);
  assert.match(body, /作業フォルダのファイルと添付はそのまま残ります/);
  assert.match(body, /エージェントの設定（プロンプト・ツール・スキル）は最新の内容になります/);
  assert.match(body, /モデルと Effort は変わりません/);
  assert.match(body, /クリア後の入力欄で、別のエージェントを選び直せます/);
});

test("境界の文言は、上の会話がモデルへ渡らないことを言葉で示す", () => {
  assert.equal(CONTEXT_RESET_LABEL, "ここから新しいコンテキスト（上の会話はモデルに渡りません）");
});

test("状態タグは要約済みと除外に加えて、文脈外を区別し、有効な発言には付けない", () => {
  assert.equal(contextTagOf("summarized"), "要約済み");
  assert.equal(contextTagOf("excluded"), "除外");
  assert.equal(contextTagOf("reset"), "コンテキスト外");
  assert.equal(contextTagOf("active"), undefined);
  assert.equal(contextTagOf(undefined), undefined);
  assert.match(contextTagTitle("reset"), /要約も残りません/);
});
