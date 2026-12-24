// セッションの作業フォルダを出せる条件を固定する。表示方法は desktop=右パネル / singleColumn=全画面シートだが、
// root の可用性は layout に依存させない (run_end での取り直しは client/test/chatRunReducer.test.ts が見る)。
import assert from "node:assert/strict";
import test from "node:test";
import { sessionFilesRoot } from "../src/lib/sessionFiles";

const cwd = ".u7agent/sessions/01a0b4cf";

test("チャット画面では選択中セッションの root を返す", () => {
  assert.equal(sessionFilesRoot({ chatView: true, cwd }), cwd);
});

test("設定ページと新規会話は出さない (ワークスペース root へ落とさない)", () => {
  assert.equal(sessionFilesRoot({ chatView: false, cwd }), "", "設定ページでは出さない");
  assert.equal(sessionFilesRoot({ chatView: true, cwd: "" }), "", "root が無ければ出さない");
});
