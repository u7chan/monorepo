// 設定 → GitHub の入力規則と、GitHub から戻ったときの受け渡し。
import assert from "node:assert/strict";
import test from "node:test";
import {
  githubInstallUrl,
  githubPublishBlocked,
  manifestReturn,
  newPinProblem,
  pinDigits,
} from "../src/lib/githubSettings";

test("GitHub から戻った URL の code と state だけを取り出し、残りのクエリは保つ", () => {
  assert.deepEqual(manifestReturn("?code=abc&state=xyz"), { code: "abc", state: "xyz", rest: "" });
  assert.deepEqual(manifestReturn("?space=s1&code=abc&state=xyz"), { code: "abc", state: "xyz", rest: "?space=s1" });
  for (const search of ["", "?code=abc", "?state=xyz", "?code=&state=xyz"]) assert.equal(manifestReturn(search), null);
});

test("貼り付けた PIN から数字の 6 桁だけを取り出す", () => {
  assert.equal(pinDigits("123 456"), "123456");
  assert.equal(pinDigits("１２３-abc"), "123");
  assert.equal(pinDigits("1234567"), "123456");
});

test("PIN は長さと確認の一致を求める", () => {
  assert.match(newPinProblem("12345", "12345")!, /数字 6 桁/);
  assert.match(newPinProblem("123456", "123457")!, /一致しません/);
  assert.equal(newPinProblem("123456", "123456"), undefined);
});

test("App の名前が分からない間は、インストールの一覧へ送る", () => {
  assert.equal(githubInstallUrl("my-app"), "https://github.com/apps/my-app/installations/new");
  assert.equal(githubInstallUrl(null), "https://github.com/settings/installations");
});

test("準備が済むまで、会話からの PR 作成を有効にできない理由を出す", () => {
  const ready = {
    relayConfigured: true,
    registrable: true,
    pinSet: true,
    app: { appId: "1", slug: null },
    keyAvailable: true,
    keyErrorMessage: null,
    publishEnabled: false,
  };
  assert.equal(githubPublishBlocked(ready), undefined);
  assert.match(githubPublishBlocked({ ...ready, relayConfigured: false })!, /中継/);
  assert.match(githubPublishBlocked({ ...ready, app: null })!, /App/);
  assert.match(githubPublishBlocked({ ...ready, pinSet: false })!, /PIN/);
});
