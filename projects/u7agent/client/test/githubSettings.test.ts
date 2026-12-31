// 設定 → GitHub の入力規則と、GitHub から戻ったときの受け渡し。
import assert from "node:assert/strict";
import test from "node:test";
import { githubInstallUrl, manifestReturn, newPinProblem } from "../src/lib/githubSettings";

test("GitHub から戻った URL の code と state だけを取り出し、残りのクエリは保つ", () => {
  assert.deepEqual(manifestReturn("?code=abc&state=xyz"), { code: "abc", state: "xyz", rest: "" });
  assert.deepEqual(manifestReturn("?space=s1&code=abc&state=xyz"), { code: "abc", state: "xyz", rest: "?space=s1" });
  for (const search of ["", "?code=abc", "?state=xyz", "?code=&state=xyz"]) assert.equal(manifestReturn(search), null);
});

test("PIN は長さと確認の一致を求める", () => {
  assert.match(newPinProblem("12345", "12345")!, /6 文字以上/);
  assert.match(newPinProblem("123456", "123457")!, /一致しません/);
  assert.equal(newPinProblem("123456", "123456"), undefined);
});

test("App の名前が分からない間は、インストールの一覧へ送る", () => {
  assert.equal(githubInstallUrl("my-app"), "https://github.com/apps/my-app/installations/new");
  assert.equal(githubInstallUrl(null), "https://github.com/settings/installations");
});
