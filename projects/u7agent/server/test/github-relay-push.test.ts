// 作成済みの PR へのコミットの追加と、その拒否・復旧。GitHub へは接続しない。
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { GitResult } from "../src/github-relay/git-runner";
import { classifyPush } from "../src/github-relay/remote";
import { commit, fixture, git, options } from "./github-relay-fixture";

const LOST: GitResult = { ok: false, stdout: Buffer.alloc(0), stderr: "", overflow: false, timedOut: true };

/** PR を 1 つ作り、その上に 1 コミット積んだ状態。`onPush` は追加の push にだけ割り込む */
async function opened(t: TestContext, onPush?: (run: () => Promise<GitResult>) => Promise<GitResult>) {
  let updating = false;
  const f = await fixture(t, { onPush: (run) => (updating && onPush ? onPush(run) : run()) });
  const repo = f.clone();
  const first = commit(repo, { "a.txt": "first\n" });
  const { candidate } = await f.prepare();
  await f.relay.preparePublication({ candidateId: candidate.id, title: "題名", body: "" });
  const created = await f.relay.executePublication(candidate.id);
  assert.equal(created.stage, "completed", created.error ?? "");
  updating = true;
  const second = commit(repo, { "a.txt": "second\n" });
  const { branch } = created;
  const head = () => git(f.upstream, "rev-parse", `refs/heads/${branch}`);
  const propose = async () => {
    const { id } = (await f.prepare("repo", undefined, 1)).candidate;
    return f.relay.preparePublication({ candidateId: id });
  };
  /** 他者が PR のブランチへ push する */
  const interfere = () => {
    git(f.upstream, "checkout", "-q", branch);
    const oid = commit(f.upstream, { "other.txt": "other\n" });
    git(f.upstream, "checkout", "-q", "main");
    return oid;
  };
  return { f, repo, first, second, branch, head, propose, interfere };
}

test("adds commits to the same pull request, one approval at a time", options, async (t) => {
  const { f, repo, first, second, branch, head, propose } = await opened(t);
  const main = git(f.upstream, "rev-parse", "main");
  const publication = await propose();
  assert.equal(publication.branch, branch);
  assert.equal(publication.base.oid, first);
  assert.deepEqual(publication.target, {
    number: 1,
    url: "https://github.com/owner/repo/pull/1",
    title: "題名",
    base: "main",
  });
  assert.equal(head(), first, "承認の前は書き込まない");

  const [done, again] = await Promise.all([
    f.relay.executePublication(publication.id),
    f.relay.executePublication(publication.id),
  ]);
  assert.equal(done.stage, "completed", done.error ?? "");
  assert.deepEqual(again, done);
  assert.equal(head(), second);
  assert.deepEqual(f.hub.tokens.get(f.pushes.at(-1)!.token!), {
    permissions: { contents: "write" },
    repository_ids: [42],
  });

  const third = commit(repo, { "a.txt": "third\n" });
  assert.equal((await f.relay.executePublication((await propose()).id)).stage, "completed");
  assert.equal(head(), third);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(f.pushes.length, 3);
  assert.equal(git(f.upstream, "rev-parse", "main"), main);
});

test("accepts only an open pull request that the App opened from its own branch", options, async (t) => {
  const { f } = await opened(t);
  const [pull] = f.hub.pulls;
  const original = structuredClone(pull!);
  const changes = [
    ["pull_request_closed", { state: "closed" as const }],
    ["pull_request_not_owned", { user: { login: "someone", type: "User" } }],
    ["pull_request_not_owned", { user: { login: "other-app[bot]", type: "Bot" } }],
    ["pull_request_not_owned", { head: { ...original.head, ref: "main" } }],
    ["pull_request_not_owned", { head: { ...original.head, repo: { id: 99 } } }],
  ] as const;
  for (const [code, change] of changes) {
    Object.assign(pull!, structuredClone(original), change);
    await f.rejects(code, "repo", undefined, 1);
  }
  Object.assign(pull!, structuredClone(original));
  f.hub.repositories[0]!.default_branch = original.head.ref;
  assert.match(await f.rejects("pull_request_not_owned", "repo", undefined, 1), /既定のブランチ/);
  await assert.rejects(f.prepare("repo", undefined, 2), /PR #2 が owner\/repo にありません/);
  assert.equal(f.pushes.length, 1);
});

test("accepts only one commit on top of the current head", options, async (t) => {
  const { f, repo, first, interfere } = await opened(t);
  commit(repo, { "a.txt": "two commits\n" });
  assert.match(await f.rejects("not_one_commit", "repo", undefined, 1), /先頭/);

  git(repo, "reset", "-q", "--hard", first);
  git(repo, "commit", "-q", "--amend", "-m", "rewritten");
  await f.rejects("not_one_commit", "repo", undefined, 1);

  git(repo, "reset", "-q", "--hard", first);
  commit(repo, { "a.txt": "behind\n" });
  interfere();
  await f.rejects("not_one_commit", "repo", undefined, 1);
  assert.equal(f.pushes.length, 1);
});

test("writes nothing when the pull request changed while waiting for approval", options, async (t) => {
  const reasons = {
    moved: /PR のブランチが変わりました/,
    closed: /開いていません/,
    "became the default branch": /既定のブランチ/,
    "moved while pushing": /PR のブランチが変わりました/,
  };
  for (const [change, reason] of Object.entries(reasons)) {
    let during = () => {};
    const { f, branch, head, propose, interfere } = await opened(t, (run) => {
      during();
      return run();
    });
    const { id } = await propose();
    let expected = head();
    if (change === "moved") expected = interfere();
    else if (change === "closed") f.hub.pulls[0]!.state = "closed";
    else if (change === "became the default branch") f.hub.repositories[0]!.default_branch = branch;
    else during = () => void (expected = interfere());
    const result = await f.relay.executePublication(id);
    assert.equal(result.stage, "failed", change);
    assert.equal(result.published, false);
    assert.match(result.error!, reason);
    assert.equal(f.pushes.length, change === "moved while pushing" ? 2 : 1, change);
    assert.equal(head(), expected, "他者のコミットを消さない");
  }
});

test("settles a lost response from the head of the branch", options, async (t) => {
  const arrived = await opened(t, async (run) => {
    await run();
    return LOST;
  });
  assert.equal((await arrived.f.relay.executePublication((await arrived.propose()).id)).stage, "completed");

  const lost = await opened(t, async () => LOST);
  const { id } = await lost.propose();
  assert.equal((await lost.f.relay.executePublication(id)).stage, "needs_check");
  await assert.rejects(lost.f.relay.createPullRequest(id), /やり直せる状態ではありません/);
  lost.f.advance(10 * 60_000);
  const failed = await lost.f.relay.checkPublication(id);
  assert.equal(failed.stage, "failed");
  assert.match(failed.error!, /追加されていません/);

  const unclear = await opened(t, async () => LOST);
  const other = await unclear.propose();
  await unclear.f.relay.executePublication(other.id);
  unclear.interfere();
  unclear.f.advance(10 * 60_000);
  assert.equal((await unclear.f.relay.checkPublication(other.id)).stage, "needs_check");
});

test("recovers a push that was interrupted by a restart, without writing", options, async (t) => {
  const { f, propose } = await opened(t);
  const { id } = await propose();
  const done = await f.relay.executePublication(id);
  const path = join(f.root, "relay", "publications", `${id}.json`);
  writeFileSync(path, JSON.stringify({ ...done, stage: "pushing", published: false }));
  const reopened = await f.openPublications();
  assert.equal((await reopened.get(id)).stage, "needs_check");
  await reopened.recover();
  assert.equal((await reopened.get(id)).stage, "completed");
  assert.equal(f.pushes.length, 2);
});

test("refuses a malformed pull request number", options, async (t) => {
  const f = await fixture(t);
  for (const value of ["0", "-1", "1e3", "abc", ""]) {
    const response = await f.relayApp.request(`/v1/candidates?owner=owner&repo=repo&pullRequest=${value}`, {
      method: "POST",
      headers: { Authorization: "Bearer relay-token-0123456789abcdef" },
      body: "x",
    });
    assert.equal(response.status, 400, value);
  }
});

test("a fast-forward counts only when an update was asked for", () => {
  const classify = (flag: string, updating: boolean) =>
    classifyPush(
      { stdout: Buffer.from(`${flag}\tabc:refs/heads/x\ta..b\n`), stderr: "", ok: true, timedOut: false },
      updating,
    ).state;
  assert.equal(classify(" ", true), "updated");
  assert.equal(classify(" ", false), "unknown");
  assert.equal(classify("=", true), "unknown", "先頭の照合で決める");
});
