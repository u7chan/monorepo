// 候補の公開（App の認証、push、PR の作成）と復旧を通す。GitHub へは接続しない。

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { prepareGithubPublication } from "../src/github-candidate";
import type { GitResult } from "../src/github-relay/git-runner";
import { createGithubRelayClient } from "../src/github-relay/client";
import { createGithubApp } from "../src/github-relay/github-app";
import { GithubRelayRejection } from "../src/github-relay/protocol";
import { classifyPush } from "../src/github-relay/remote";
import { createSecretMasker } from "../src/redact";
import {
  commit,
  createFakeGithub,
  fixture,
  git,
  options,
  REGISTERED_SECRET,
  RELAY_TOKEN,
} from "./github-relay-fixture";

type Fixture = Awaited<ReturnType<typeof fixture>>;

const CREATE_PR = "POST /repos/owner/repo/pulls";
const LOST: GitResult = { ok: false, stdout: Buffer.alloc(0), stderr: "", overflow: false, timedOut: true };

async function proposed(t: TestContext, extra: Parameters<typeof fixture>[1] = {}) {
  const f = await fixture(t, extra);
  const oid = commit(f.clone(), { "a.txt": "changed\n" });
  const { candidate } = await f.prepare();
  const publication = await f.relay.preparePublication({ candidateId: candidate.id, title: "題名", body: "本文\n" });
  return { f, oid, candidate, publication, id: publication.id };
}

const branches = (f: Fixture) =>
  git(f.upstream, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/tags");
const headOf = (f: Fixture, branch: string) => git(f.upstream, "rev-parse", `refs/heads/${branch}`);
const lostConnection = () => {
  throw new Error("socket hang up");
};

test("publishes exactly the fixed commit as a new branch and a pull request, once", options, async (t) => {
  const { f, oid, publication, id } = await proposed(t);
  const main = headOf(f, "main");
  assert.equal(publication.stage, "prepared");
  assert.match(publication.branch, /^u7agent\/[0-9a-f]{16}$/);
  assert.equal(branches(f), "main");

  // 固定した後の作業ツリーは影響しない
  commit(join(f.chat, "repo"), { "a.txt": "later\n" });
  const [first, second] = await Promise.all([f.relay.executePublication(id), f.relay.executePublication(id)]);
  assert.equal(first.stage, "completed", first.error ?? "");
  assert.deepEqual(first.pullRequest, { number: 1, url: "https://github.com/owner/repo/pull/1" });
  assert.deepEqual(second, first);
  assert.deepEqual(await f.relay.createPullRequest(id), first);
  assert.equal(headOf(f, publication.branch), oid);
  assert.equal(headOf(f, "main"), main);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(f.pushes.length, 1);
  assert.deepEqual(f.storedCandidates(), []);

  const { permissions, repository_ids: ids } = f.hub.tokens.get(f.pushes[0]!.token!)!;
  assert.deepEqual({ permissions, ids }, { permissions: { contents: "write", pull_requests: "write" }, ids: [42] });
});

test("credentials never reach responses, records, logs, or git arguments", options, async (t) => {
  const logs: string[] = [];
  for (const level of ["log", "warn", "error"] as const) {
    t.mock.method(console, level, (...args: unknown[]) => void logs.push(args.join(" ")));
  }
  const { f, id } = await proposed(t, { onPush: async () => ({ ...LOST, stderr: "fatal: lost" }) });
  f.hub.intercept = (request, handle) => (request === CREATE_PR ? lostConnection() : handle());
  const result = await f.relay.executePublication(id);
  const dir = join(f.root, "relay", "publications");
  const seen = [
    JSON.stringify(result),
    ...logs,
    ...f.pushes.flatMap((run) => run.args),
    ...readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")),
  ].join("\n");
  assert.match(seen, /needs_check/);
  assert.doesNotMatch(seen, /ghs_|PRIVATE KEY|x-access-token|relay-token/);
});

test("a candidate is used once, and disappears when it expires or is declined", options, async (t) => {
  const { f, candidate, id } = await proposed(t, { limits: { candidateTtlMs: 1000 } });
  const text = { candidateId: candidate.id, title: "other", body: "" };
  await assert.rejects(f.relay.preparePublication(text), /すでに固定/);
  f.advance(1000);
  await assert.rejects(f.relay.executePublication(id), /期限/);
  await assert.rejects(f.relay.preparePublication(text), /期限/);

  const next = (await f.prepare()).candidate;
  await f.relay.preparePublication({ ...text, candidateId: next.id });
  await f.relay.deleteCandidate(next.id);
  await assert.rejects(f.relay.executePublication(next.id), /期限/);
  assert.equal(branches(f), "main");
  assert.ok([...f.hub.tokens.values()].every((grant) => grant.permissions.contents !== "write"));
});

test("rejects unusable or secret pull request text", options, async (t) => {
  const f = await fixture(t);
  commit(f.clone(), { "a.txt": "changed\n" });
  const { id: candidateId } = (await f.prepare()).candidate;
  const masker = createSecretMasker([REGISTERED_SECRET]);
  for (const [title, body] of [
    ["", ""],
    ["a\nb", ""],
    ["x".repeat(257), ""],
    ["ok", "x".repeat(65_537)],
    ["ok", `ghp_${"a1B2".repeat(9)}`],
    ["ok", REGISTERED_SECRET],
  ] as const) {
    await assert.rejects(
      prepareGithubPublication({ relay: f.relay, masker, candidateId, title, body }),
      GithubRelayRejection,
    );
  }
  await prepareGithubPublication({ relay: f.relay, masker, candidateId, title: "ok", body: "" });
});

test("writes nothing when the repository or the base changed after the confirmation", options, async (t) => {
  const changes: [RegExp, (f: Fixture) => void][] = [
    [/選ばれていません/, (f) => (f.hub.repositories = [])],
    [/非公開/, (f) => (f.hub.repositories = [f.hub.repository(42, "repo", true)])],
    [/改名/, (f) => (f.hub.repositories = [f.hub.repository(42, "renamed")])],
    [/選ばれていません/, (f) => (f.hub.repositories = [f.hub.repository(43, "repo")])],
    [/履歴が書き換わっています/, (f) => git(f.upstream, "commit", "-q", "--amend", "-m", "rewritten")],
    [
      /ブランチが owner\/repo にありません/,
      (f) => {
        git(f.upstream, "checkout", "-q", "-b", "other");
        git(f.upstream, "branch", "-D", "main");
      },
    ],
  ];
  for (const [reason, change] of changes) {
    const { f, id } = await proposed(t);
    change(f);
    const result = await f.relay.executePublication(id);
    assert.equal(result.stage, "failed");
    assert.match(result.error!, reason);
    assert.equal(f.pushes.length, 0);
    assert.deepEqual(await f.relay.executePublication(id), result);
  }
});

test("continues when the base has only moved on", options, async (t) => {
  const { f, id } = await proposed(t);
  commit(f.upstream, { "later.txt": "later\n" });
  assert.equal((await f.relay.executePublication(id)).stage, "completed");
});

test("never takes over an existing branch, even one with the same commit", options, async (t) => {
  for (const [sameCommit, whilePushing] of [
    [true, false],
    [true, true],
    [false, true],
  ]) {
    let occupy = () => {};
    const { f, oid, publication, id } = await proposed(t, {
      onPush: (run) => {
        occupy();
        return run();
      },
    });
    const target = sameCommit ? oid : headOf(f, "main");
    const create = () => {
      git(f.upstream, "fetch", "-q", join(f.chat, "repo"), "HEAD");
      git(f.upstream, "branch", publication.branch, target);
    };
    if (whilePushing) occupy = create;
    else create();
    const result = await f.relay.executePublication(id);
    assert.equal(result.stage, "failed");
    assert.match(result.error!, /同じ名前のブランチ/);
    assert.equal(headOf(f, publication.branch), target);
    assert.equal(f.hub.pulls.length, 0);
  }
});

test("finishes when only the response of the pull request is lost", options, async (t) => {
  const { f, id } = await proposed(t);
  f.hub.intercept = (request, handle) => {
    if (request !== CREATE_PR) return undefined;
    handle();
    return lostConnection();
  };
  const result = await f.relay.executePublication(id);
  assert.equal(result.stage, "completed", result.error ?? "");
  assert.equal(f.hub.pulls.length, 1);
});

test("a lost push response needs a person, even if the branch has the same commit", options, async (t) => {
  const { f, id } = await proposed(t, {
    onPush: async (run) => {
      await run();
      return LOST;
    },
  });
  for (const result of [await f.relay.executePublication(id), await f.relay.checkPublication(id)]) {
    assert.equal(result.stage, "needs_check");
    assert.match(result.error!, /断定できません/);
  }
  assert.equal(f.hub.pulls.length, 0);

  f.hub.installations[0]!.suspended_at = "2026-01-01T00:00:00Z";
  assert.equal((await f.relay.createPullRequest(id)).stage, "needs_check");
  f.hub.installations[0]!.suspended_at = null;
  assert.equal((await f.relay.createPullRequest(id)).stage, "completed");
  assert.equal(f.hub.pulls.length, 1);
});

test("finds a pull request after a restart when its response and the lookup were both lost", options, async (t) => {
  const { f, id } = await proposed(t);
  let created = false;
  f.hub.intercept = (request, handle) => {
    if (request === CREATE_PR) {
      handle();
      created = true;
    }
    return created ? lostConnection() : undefined;
  };
  const lost = await f.relay.executePublication(id);
  assert.equal(lost.stage, "pushed");
  assert.match(lost.error!, /作成できたかを確認できていません/);
  // 復旧の前にやり直しても、未作成とは断定しない
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retried = await f.relay.createPullRequest(id);
    assert.equal(retried.stage, "pushed");
    assert.match(retried.error!, /ブランチは公開済みです。PR の作成を続けられませんでした/);
    assert.doesNotMatch(retried.error!, /作成できていません/);
  }

  f.hub.intercept = undefined;
  const reopened = await f.openPublications();
  await reopened.recover();
  const found = await reopened.get(id);
  assert.equal(found.stage, "completed");
  assert.equal(found.pullRequest?.number, 1);
  assert.equal(f.hub.pulls.length, 1);
});

test("adopts a pull request that appeared just before the retry", options, async (t) => {
  const { f, id } = await proposed(t);
  f.hub.intercept = (request, handle) => {
    if (request !== CREATE_PR) return undefined;
    handle();
    return handle();
  };
  const result = await f.relay.executePublication(id);
  assert.equal(result.stage, "completed", result.error ?? "");
  assert.equal(f.hub.pulls.length, 1);
});

test("a branch deleted after the push is never reported as unpublished", options, async (t) => {
  const { f, publication, id } = await proposed(t);
  f.hub.intercept = (request) => (request === CREATE_PR ? new Response("{}", { status: 422 }) : undefined);
  assert.equal((await f.relay.executePublication(id)).stage, "pushed");
  f.hub.intercept = undefined;
  git(f.upstream, "branch", "-D", publication.branch);
  f.advance(60 * 60_000);
  for (const result of [
    await f.relay.createPullRequest(id),
    await f.relay.checkPublication(id),
    await f.relay.checkPublication(id),
  ]) {
    assert.equal(result.stage, "needs_check");
    assert.match(result.error!, /すでに公開されています/);
  }
  assert.equal(f.hub.pulls.length, 0);
});

test("prefers the pull request that matches the confirmed base", options, async (t) => {
  const { f, id } = await proposed(t);
  f.hub.intercept = (request) => (request === CREATE_PR ? new Response("{}", { status: 422 }) : undefined);
  const { branch, commitOid } = await f.relay.executePublication(id);
  f.hub.intercept = undefined;
  const pull = (number: number, base: string) => ({
    number,
    html_url: `https://github.com/owner/repo/pull/${number}`,
    state: "open" as const,
    head: { ref: branch, sha: commitOid, repo: { id: 42 } },
    base: { ref: base },
  });
  f.hub.pulls.push(pull(1, "release"), pull(2, "main"));
  const result = await f.relay.checkPublication(id);
  assert.equal(result.stage, "completed");
  assert.equal(result.pullRequest?.number, 2);
});

test("does not guess after a push whose result is unknown", options, async (t) => {
  const { f, oid, publication, id } = await proposed(t, { onPush: async () => LOST });
  assert.equal((await f.relay.executePublication(id)).stage, "needs_check");
  assert.equal((await f.relay.checkPublication(id)).stage, "needs_check");
  assert.equal((await f.relay.createPullRequest(id)).stage, "needs_check");
  assert.equal(f.hub.pulls.length, 0);

  // 遅れて成立した push を、照合で見つける
  git(f.upstream, "fetch", "-q", join(f.chat, "repo"), "HEAD");
  git(f.upstream, "branch", publication.branch, oid);
  assert.equal((await f.relay.checkPublication(id)).stage, "needs_check");
  assert.equal((await f.relay.createPullRequest(id)).stage, "completed");

  const other = await proposed(t, { onPush: async () => LOST });
  await other.f.relay.executePublication(other.id);
  other.f.advance(10 * 60_000);
  const failed = await other.f.relay.checkPublication(other.id);
  assert.equal(failed.stage, "failed");
  assert.match(failed.error!, /公開されたブランチはありません/);
});

test("retries only the pull request, without pushing again", options, async (t) => {
  const { f, id } = await proposed(t);
  f.hub.intercept = (request) =>
    request === CREATE_PR
      ? new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 })
      : undefined;
  const failed = await f.relay.executePublication(id);
  assert.equal(failed.stage, "pushed");
  assert.match(failed.error!, /ブランチは公開済み.*Resource not accessible/);

  f.hub.intercept = undefined;
  const [first, second] = await Promise.all([f.relay.createPullRequest(id), f.relay.createPullRequest(id)]);
  assert.equal(first.stage, "completed");
  assert.deepEqual(second, first);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(f.pushes.length, 1);
});

test("stops when the published branch or the pull request no longer matches", options, async (t) => {
  const { f, publication, id } = await proposed(t);
  f.hub.intercept = (request) => (request === CREATE_PR ? new Response("{}", { status: 422 }) : undefined);
  await f.relay.executePublication(id);
  f.hub.intercept = undefined;
  git(f.upstream, "branch", "-f", publication.branch, "main");
  const changed = await f.relay.createPullRequest(id);
  assert.equal(changed.stage, "needs_check");
  assert.equal(f.hub.pulls.length, 0);

  const other = await proposed(t);
  other.f.hub.intercept = (request, handle) => {
    if (request !== CREATE_PR) return undefined;
    git(other.f.upstream, "branch", "-f", other.publication.branch, "main");
    return handle();
  };
  const mismatched = await other.f.relay.executePublication(other.id);
  assert.equal(mismatched.stage, "needs_check");
  assert.equal(mismatched.pullRequest?.number, 1);
});

test("recovers from a restart at each stage without writing", options, async (t) => {
  const { f, publication, id } = await proposed(t);
  const done = await f.relay.executePublication(id);
  const path = join(f.root, "relay", "publications", `${id}.json`);
  const [pull] = f.hub.pulls;
  const restart = async (stage: string) => {
    writeFileSync(path, JSON.stringify({ ...done, stage, published: stage !== "pushing", pullRequest: null }));
    const reopened = await f.openPublications();
    const before = await reopened.get(id);
    await reopened.recover();
    return { reopened, before: before.stage, after: await reopened.get(id) };
  };

  pull!.state = "closed";
  for (const [stage, before] of [
    ["pushing", "needs_check"],
    ["creating_pull_request", "pushed"],
  ] as const) {
    const result = await restart(stage);
    assert.equal(result.before, before);
    assert.equal(result.after.stage, "completed");
    assert.deepEqual(result.after.pullRequest, done.pullRequest);
  }

  f.hub.pulls.length = 0;
  assert.equal((await restart("pushing")).after.stage, "needs_check");
  for (const stage of ["pushed", "creating_pull_request"]) {
    const { after } = await restart(stage);
    assert.equal(after.stage, "pushed");
    assert.match(after.error!, /PR の作成だけをやり直せます/);
  }
  assert.equal(f.hub.pulls.length, 0);
  assert.equal((await (await restart("pushing")).reopened.createPullRequest(id)).stage, "completed");

  f.hub.pulls.length = 0;
  git(f.upstream, "branch", "-D", publication.branch);
  assert.equal((await restart("pushing")).after.stage, "needs_check");
  const gone = await restart("creating_pull_request");
  assert.equal(gone.after.stage, "needs_check");
  assert.match(gone.after.error!, /すでに公開されています/);
  f.advance(60 * 60_000);
  assert.equal((await gone.reopened.check(id)).stage, "needs_check");
  assert.equal((await gone.reopened.createPullRequest(id)).stage, "needs_check");
  assert.equal(f.pushes.length, 1);
});

test("a stage is recorded before GitHub is written to", options, async (t) => {
  const stages: string[] = [];
  let path = "";
  const record = () => void stages.push((JSON.parse(readFileSync(path, "utf8")) as { stage: string }).stage);
  const { f, id } = await proposed(t, {
    onPush: (run) => {
      record();
      return run();
    },
  });
  path = join(f.root, "relay", "publications", `${id}.json`);
  f.hub.intercept = (request) => {
    if (request === CREATE_PR) record();
    return undefined;
  };
  await f.relay.executePublication(id);
  assert.deepEqual(stages, ["pushing", "creating_pull_request"]);
});

test("lists every page of public repositories with a token that cannot write", async () => {
  const hub = createFakeGithub({ upstream: "", defaultBranch: "main", now: Date.now });
  hub.repositories = Array.from({ length: 250 }, (_, index) => hub.repository(index + 1, `r${index}`, index === 5));
  const app = createGithubApp({ credentials: () => hub.credentials, fetchImpl: hub.fetch });
  const listed = await app.listRepositories();
  assert.equal(listed.length, 249);
  assert.ok(listed.every((item) => item.id !== 6));
  assert.deepEqual(
    [...hub.tokens.values()].map((grant) => grant.permissions),
    [{ metadata: "read" }],
  );
});

test("tells apart the ways the App can be misconfigured", async () => {
  const hub = createFakeGithub({ upstream: "", defaultBranch: "main", now: Date.now });
  const list = (credentials = hub.credentials as typeof hub.credentials | undefined) =>
    createGithubApp({ credentials: () => credentials, fetchImpl: hub.fetch }).listRepositories();
  await assert.rejects(
    createGithubApp({ credentials: () => undefined, fetchImpl: hub.fetch }).listRepositories(),
    /登録されていません/,
  );
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await assert.rejects(list({ appId: "12345", privateKey }), /認証に失敗/);
  hub.intercept = () => new Response(JSON.stringify({ message: "Integration not found" }), { status: 404 });
  await assert.rejects(list(), /認証に失敗/);
  hub.intercept = undefined;
  const [installation] = hub.installations;
  hub.installations = [];
  await assert.rejects(list(), /インストールされていません/);
  hub.installations = [{ ...installation!, suspended_at: "2026-01-01T00:00:00Z" }];
  await assert.rejects(list(), /停止/);
  hub.installations = [{ ...installation!, permissions: { contents: "read" } }];
  await assert.rejects(list(), /権限が足りません/);
});

test("gives the relay the registered App again after a restart or a change", options, async (t) => {
  const f = await fixture(t);
  const headers = { Authorization: `Bearer ${RELAY_TOKEN}` };
  assert.equal((await f.relayApp.request("/v1/repositories", { headers })).status, 503);
  assert.equal((await f.relay.repositories()).length, 1);
  Object.assign(f.credentials, { current: undefined, fingerprint: null });
  assert.deepEqual(await f.relay.checkApp(), {
    slug: "test-app",
    repositories: [{ id: 42, owner: "owner", repo: "repo", defaultBranch: "main" }],
    problem: null,
    issues: true,
  });

  f.hub.installations = [];
  const check = await f.relay.checkApp();
  assert.equal(check.slug, "test-app");
  assert.match(check.problem!, /インストールされていません/);

  f.registered.app = null;
  await f.relay.syncApp();
  assert.equal(f.credentials.current, undefined);
  await assert.rejects(f.relay.repositories(), /登録されていません/);
  const broken = { method: "PUT", headers, body: JSON.stringify({ appId: "1", privateKey: "broken-value" }) };
  const response = await f.relayApp.request("/v1/app", broken);
  assert.equal(response.status, 400);
  assert.doesNotMatch(await response.text(), /broken-value/);
});

test("a slow sync cannot put a removed App back into the relay", async () => {
  let app: { appId: string; privateKey: string } | null = { appId: "1", privateKey: "old" };
  let held: string | null = null;
  const signal = () => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const [started, blocked] = [signal(), signal()];
  const methods: string[] = [];
  let first = true;
  const relay = createGithubRelayClient({
    baseUrl: "http://relay.test",
    token: RELAY_TOKEN,
    app: () => app,
    fetchImpl: async (_url, init) => {
      methods.push(init?.method ?? "GET");
      if (init?.method === "PUT") held = "stored";
      else if (init?.method === "DELETE") held = null;
      else if (first) {
        first = false;
        started.resolve();
        await blocked.promise;
      }
      return Response.json({ fingerprint: held });
    },
  });
  const slow = relay.syncApp();
  await started.promise;
  app = null;
  const removal = relay.syncApp();
  blocked.resolve();
  await Promise.all([slow, removal]);
  assert.equal(held, null);
  assert.deepEqual(methods, ["GET", "PUT", "GET", "DELETE"]);
});

test("reads the outcome of a push without trusting the exit code alone", () => {
  const classify = (stdout: string, stderr = "", ok = false, timedOut = false) =>
    classifyPush({ stdout: Buffer.from(stdout), stderr, ok, timedOut });
  const line = (flag: string, summary: string) =>
    `To https://github.com/o/r.git\n${flag}\tabc:refs/heads/x\t${summary}\nDone\n`;
  assert.deepEqual(classify(line("*", "[new branch]"), "", true), { state: "created" });
  assert.equal(classify(line("=", "[up to date]"), "", true).state, "rejected");
  const workflow = classify(
    line(
      "!",
      "[remote rejected] (refusing to allow a GitHub App to create or update workflow `.github/workflows/x.yml` without `workflows` permission)",
    ),
  );
  assert.ok(workflow.state === "rejected" && workflow.reason.includes(".github/workflows"));
  assert.equal(classify(line("!", "[remote failure] (remote failed to report status)")).state, "unknown");
  assert.equal(classify("", "fatal: unable to access 'https://github.com/o/r.git/': 403").state, "rejected");
  assert.equal(
    classify("", "fatal: could not read Username for 'https://github.com': terminal prompts disabled").state,
    "rejected",
  );
  assert.equal(classify("", "fatal: unable to access 'x'", false, true).state, "unknown");
  assert.equal(classify("", "error: RPC failed; curl 56\nfatal: the remote end hung up unexpectedly").state, "unknown");
});
