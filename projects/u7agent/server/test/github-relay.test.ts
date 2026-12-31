// 会話のコミットが候補になるまでを通す。git か Landlock の無い環境では skip する (CI の test イメージには両方ある)。

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { httpError } from "../src/errors";
import { parseGithubRemote } from "../src/github-candidate";
import { createGitRunner, restrictsReads } from "../src/github-relay/git-runner";
import { resolveGithubRelayPort } from "../src/github-relay/port";
import { GITHUB_RELAY_LIMITS, type GithubRelayLimits } from "../src/github-relay/protocol";
import { detectSecretContent } from "../src/github-relay/secret-content";
import {
  commit,
  fixture,
  git,
  GIT_ENV,
  LANDLOCK,
  options,
  REGISTERED_SECRET,
  RELAY_TOKEN,
  write,
} from "./github-relay-fixture";

test("turns a commit into a candidate with the same OID and everything that will be published", options, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  rmSync(join(repo, "old.txt"));
  const oid = commit(repo, { "a.txt": "one\n2\n", "日本語 名.txt": "追加\n" }, "件名\n\n本文");
  write(repo, { "a.txt": "uncommitted\n" });

  const { candidate, uncommittedChanges } = await f.prepare();
  assert.equal(uncommittedChanges, true);
  assert.deepEqual(candidate.repository, { id: 42, owner: "owner", repo: "repo" });
  assert.deepEqual(candidate.base, { name: "main", oid: git(f.upstream, "rev-parse", "HEAD") });
  assert.equal(candidate.commit.oid, oid);
  assert.equal(candidate.commit.message, "件名\n\n本文\n");
  assert.equal(candidate.commit.author.email, "author@example.com");
  assert.equal(candidate.commit.committer.name, "Committer");
  assert.deepEqual(
    candidate.files.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions })),
    [
      { path: "a.txt", status: "modified", additions: 1, deletions: 1 },
      { path: "old.txt", status: "deleted", additions: 0, deletions: 1 },
      { path: "日本語 名.txt", status: "added", additions: 1, deletions: 0 },
    ],
  );
  assert.match(candidate.diff, /^-two\n\+2$/m);
  assert.match(candidate.diff, /^\+追加$/m);
  assert.doesNotMatch(candidate.diff, /uncommitted/);

  const stored = f.candidateRepo(candidate.id);
  assert.equal(git(stored, "rev-parse", "refs/heads/candidate"), oid);
  git(stored, "fsck", "--strict", "candidate");
  assert.deepEqual(f.leftovers(), []);
});

test("reports untracked files even when the repository hides them, and never guesses", options, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  commit(repo, { "a.txt": "changed\n" });
  git(repo, "config", "status.showUntrackedFiles", "no");
  assert.equal((await f.prepare()).uncommittedChanges, false);
  write(repo, { "new.txt": "untracked\n" });
  assert.equal((await f.prepare()).uncommittedChanges, true);
  writeFileSync(join(repo, ".git", "index"), "broken");
  await f.rejects("status_failed");
});

test("accepts partial and shallow clones", options, async (t) => {
  const f = await fixture(t);
  for (const [name, args] of [
    ["partial", ["--filter=blob:none"]],
    ["shallow", ["--depth=1"]],
  ] as const) {
    const repo = f.clone(name, ...args);
    const oid = commit(repo, { "a.txt": `${name}\n` });
    const { candidate, uncommittedChanges } = await f.prepare(name);
    assert.equal(candidate.commit.oid, oid);
    assert.equal(uncommittedChanges, false);
  }
});

test("uses the default branch, another existing base, and a base that has moved on", options, async (t) => {
  const f = await fixture(t, { defaultBranch: "trunk" });
  git(f.upstream, "branch", "release/1.x");
  const repo = f.clone();
  const parent = git(repo, "rev-parse", "HEAD");
  commit(repo, { "a.txt": "changed\n" });
  assert.equal((await f.prepare()).candidate.base.name, "trunk");

  const moved = commit(f.upstream, { "later.txt": "later\n" });
  const { candidate } = await f.prepare();
  assert.equal(candidate.base.oid, moved);
  assert.equal(candidate.commit.parentOid, parent);
  assert.deepEqual(
    candidate.files.map((file) => file.path),
    ["a.txt"],
  );
  assert.deepEqual((await f.prepare("repo", "release/1.x")).candidate.base, { name: "release/1.x", oid: parent });

  for (const base of ["missing", "", "*", "--upload-pack=x", "a..b"]) await f.rejects("base_not_found", "repo", base);
});

test("rejects several commits so that a file added and then removed is never published", options, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  commit(repo, { "gone.txt": "temporary\n" });
  rmSync(join(repo, "gone.txt"));
  commit(repo, { "a.txt": "changed\n" });
  assert.match(await f.rejects("multiple_commits"), /git reset --soft/);

  // 追跡ブランチを書き換えて事前確認を通しても、中継が履歴を照合する
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD^");
  await f.rejects("not_one_commit");
  git(repo, "update-ref", "-d", "refs/remotes/origin/HEAD");
  git(repo, "update-ref", "-d", "refs/remotes/origin/main");
  await f.rejects("not_one_commit");
  assert.deepEqual(f.storedCandidates(), []);
});

test("rejects unusable repositories and states with a reason", options, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  await f.rejects("no_commit");
  await f.rejects("not_repository", ".");
  await f.rejects("not_repository", "missing; touch injected");
  assert.equal(existsSync(join(f.chat, "injected")), false);

  const outside = join(f.root, "outside");
  git(f.root, "clone", "-q", `file://${f.upstream}`, outside);
  symlinkSync(outside, join(f.chat, "link"));
  await f.rejects("not_repository", "link");
  await f.rejects("not_repository", "../../outside");

  git(repo, "checkout", "-q", "-b", "side");
  commit(repo, { "a.txt": "side\n" });
  git(repo, "checkout", "-q", "main");
  commit(repo, { "a.txt": "main\n" });
  assert.throws(() => git(repo, "merge", "side"));
  await f.rejects("in_progress");
  git(repo, "merge", "--abort");

  git(repo, "remote", "set-url", "origin", "https://user:private-value@github.com/owner/repo");
  assert.doesNotMatch(await f.rejects("origin"), /private-value/);
  git(repo, "remote", "set-url", "origin", "https://github.com/owner/other");
  await assert.rejects(f.prepare(), /公開リポジトリが見つかりません/);
  assert.deepEqual(f.leftovers(), []);

  git(repo, "remote", "set-url", "origin", "git@github.com:owner/repo.git");
  git(repo, "reset", "-q", "--hard", "HEAD^");
  git(repo, "commit", "-q", "--allow-empty", "-m", "empty");
  await f.rejects("empty");
});

test("rejects content that cannot be confirmed or must not be published", options, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  const start = git(repo, "rev-parse", "HEAD");
  const token = `ghp_${"a1B2".repeat(9)}`;
  const cases: [string, Record<string, string | Buffer>, string?][] = [
    ["binary", { "image.png": Buffer.from([0x89, 0, 1]) }],
    ["binary", { ".gitattributes": "*.png diff\n", "image.png": Buffer.from([0x89, 0, 1]) }],
    ["binary", { "sjis.txt": Buffer.from([0x93, 0xfa]) }],
    ["binary", { "logo.bin": "text now\n" }],
    ["lfs", { "big.dat": "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n" }],
    ["lfs", { ".gitattributes": "*.dat filter=lfs diff=lfs merge=lfs -text\n" }],
    ["submodule", { ".gitmodules": '[submodule "x"]\n\tpath = x\n\turl = https://example.com/x\n' }],
    ["secret", { "config/.env": "A=1\n" }],
    ["secret", { "a.txt": `one\ntwo\ntoken = ${token}\n` }],
    ["secret", { "a.txt": "changed\n" }, `message ${token}`],
    ["secret", { "a.txt": `value ${REGISTERED_SECRET}\n` }],
    ["secret", { "a.txt": "multi-line-1\nmulti-line-2\n" }],
    ["secret", { "a.txt": "multi-line-1\r\nmulti-line-2\r\n" }],
    ["secret", { [`.env.${token}`]: "A=1\n" }],
    ["secret", { [`.env.${REGISTERED_SECRET}`]: "A=1\n" }],
  ];
  for (const [code, files, message] of cases) {
    commit(repo, files, message);
    const reason = await f.rejects(code);
    assert.ok(!reason.includes(token) && !reason.includes(REGISTERED_SECRET));
    assert.deepEqual(f.storedCandidates(), [], code);
    git(repo, "reset", "-q", "--hard", start);
  }

  git(repo, "update-index", "--add", "--cacheinfo", `160000,${start},vendor`);
  git(repo, "commit", "-q", "-m", "gitlink");
  await f.rejects("submodule");
  git(repo, "reset", "-q", "--hard", start);

  // 確認カードに出ないヘッダへ内容を忍ばせられない
  commit(repo, { "a.txt": "changed\n" });
  const raw = git(repo, "cat-file", "commit", "HEAD").replace("\n\n", "\nnote hidden\n\n");
  const hidden = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin", "--literally"], {
    cwd: repo,
    input: `${raw}\n`,
    encoding: "utf8",
  }).trim();
  git(repo, "update-ref", "HEAD", hidden);
  await f.rejects("invalid_commit");
});

test("accepts moved and restored files whose contents already exist in the base", options, async (t) => {
  const f = await fixture(t);
  const text = Array.from({ length: 200 }, (_, index) => `line ${index}\n`).join("");
  commit(f.upstream, { "deep/er/long.txt": text });
  commit(f.upstream, { "deep/er/long.txt": "replaced\n" });
  const repo = f.clone();
  mkdirSync(join(repo, "moved"));
  git(repo, "mv", "dir/b.txt", "moved/b.txt");
  const oid = commit(repo, { "deep/er/long.txt": text, "copy.txt": "one\ntwo\n" });
  assert.equal((await f.prepare()).candidate.commit.oid, oid);
});

test("attributes in the commit cannot hide a change from the diff", options, async (t) => {
  const f = await fixture(t);
  commit(f.clone(), { ".gitattributes": "*.txt -diff\n", "a.txt": "one\nhidden?\n" });
  assert.match((await f.prepare()).candidate.diff, /^\+hidden\?$/m);
});

test("enforces the size limits", options, async (t) => {
  const cases: [Partial<GithubRelayLimits>, Record<string, string>][] = [
    [{ bundleBytes: 100 }, { "a.txt": "changed\n" }],
    [{ objects: 2 }, { "a.txt": "changed\n" }],
    [{ files: 1 }, { "a.txt": "changed\n", "c.txt": "c\n" }],
    [{ expandedBytes: 50_000 }, { "a.txt": "x".repeat(100_000) }],
    [{ lines: 1000 }, { "a.txt": "\n".repeat(2000) }],
    [{ contentBytes: 1000 }, { "a.txt": "x".repeat(2000) }],
    [{ diffBytes: 1000 }, { "a.txt": "line\n".repeat(1000) }],
  ];
  for (const [limits, files] of cases) {
    const f = await fixture(t, { limits });
    commit(f.clone(), files);
    await f.rejects("too_large");
    assert.deepEqual(f.storedCandidates(), []);
  }
});

test("finds a registered multi-line secret completed by editing only one of its lines", options, async (t) => {
  const f = await fixture(t);
  commit(f.upstream, { "key.txt": "multi-line-1\nplaceholder\n" });
  commit(f.clone(), { "key.txt": "multi-line-1\nmulti-line-2\n" });
  await f.rejects("secret");
  assert.deepEqual(f.storedCandidates(), []);
});

test("a base over the cache limit leaves nothing behind and keeps existing candidates", options, async (t) => {
  const f = await fixture(t, { limits: { baseCacheBytes: 200_000 } });
  commit(f.clone(), { "a.txt": "changed\n" });
  const { candidate } = await f.prepare();
  git(f.upstream, "checkout", "-q", "-b", "large");
  commit(f.upstream, { "large.bin": randomBytes(300_000) });

  const packs = () => readdirSync(join(f.root, "relay", "bases", "42.git", "objects", "pack")).sort();
  const before = packs();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(f.prepare("repo", "large"), /ディスク上限/);
    assert.deepEqual(packs(), before);
  }
  assert.deepEqual(f.storedCandidates(), [candidate.id]);
  git(f.candidateRepo(candidate.id), "fsck", "--strict", "candidate");
});

test("switching between bases does not download the same history again", options, async (t) => {
  const f = await fixture(t);
  git(f.upstream, "checkout", "-q", "-b", "release");
  commit(f.upstream, { "release.txt": "r\n" });
  commit(f.clone("repo", "--branch=main"), { "a.txt": "changed\n" });
  const packs = () => readdirSync(join(f.root, "relay", "bases", "42.git", "objects", "pack")).sort();
  await f.prepare("repo", "main");
  await f.prepare("repo", "release");
  const both = packs();
  await f.prepare("repo", "main");
  await f.prepare("repo", "release");
  assert.deepEqual(packs(), both);
});

test("asks for permission before fetching anything", options, async (t) => {
  const f = await fixture(t, {
    authorize: async () => {
      throw httpError(403, "選ばれていないリポジトリです");
    },
  });
  commit(f.clone(), { "a.txt": "changed\n" });
  await assert.rejects(f.prepare(), /選ばれていないリポジトリです/);
  assert.deepEqual(readdirSync(join(f.root, "relay", "bases")), []);
});

test("expires and deletes candidates, and limits how many wait", options, async (t) => {
  const f = await fixture(t, { limits: { candidates: 1, candidateTtlMs: 1000 } });
  commit(f.clone(), { "a.txt": "changed\n" });
  const first = (await f.prepare()).candidate;
  await assert.rejects(f.prepare(), /確認待ちの候補が多すぎます/);
  await f.relay.deleteCandidate(first.id);
  assert.deepEqual(f.storedCandidates(), []);

  const second = (await f.prepare()).candidate;
  const path = `/v1/candidates/${second.id}`;
  const headers = { Authorization: `Bearer ${RELAY_TOKEN}` };
  assert.deepEqual(await (await f.relayApp.request(path, { headers })).json(), second);
  f.advance(1000);
  assert.equal((await f.relayApp.request(path, { headers })).status, 404);
  assert.deepEqual(f.storedCandidates(), []);
});

test("rejects unauthenticated requests and malformed bundles", options, async (t) => {
  const f = await fixture(t);
  const path = "/v1/candidates?owner=owner&repo=repo";
  for (const headers of [{}, { Authorization: "Bearer wrong" }]) {
    assert.equal((await f.relayApp.request(path, { method: "POST", headers, body: "x" })).status, 401);
  }
  const repo = f.clone();
  commit(repo, { "a.txt": "changed\n" });
  git(repo, "tag", "v1");
  const bundle = (...args: string[]) =>
    execFileSync("git", ["bundle", "create", "-q", "-", ...args], { cwd: repo, env: GIT_ENV });
  const valid = bundle("HEAD", "^HEAD^");
  const broken = Buffer.from(valid);
  broken[broken.length - 30]! ^= 0xff;
  // 差分に出ないオブジェクトを pack に忍ばせた bundle
  const extra = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: repo,
    input: "hidden\n",
    encoding: "utf8",
  });
  const objects = git(repo, "rev-list", "--objects", "--no-object-names", "HEAD", "^HEAD^");
  const packed = execFileSync("git", ["pack-objects", "-q", "--stdout"], { cwd: repo, input: `${objects}\n${extra}` });
  const smuggled = Buffer.concat([valid.subarray(0, valid.indexOf("\n\n") + 2), packed]);
  for (const [body, code] of [
    ["not a bundle", "invalid_bundle"],
    [bundle("HEAD", "v1", "^HEAD^"), "invalid_bundle"],
    [bundle("v1", "^HEAD^"), "invalid_bundle"],
    [smuggled, "invalid_objects"],
    [bundle("HEAD"), "not_one_commit"],
    [broken, "invalid_objects"],
  ] as const) {
    const response = await f.relayApp.request(path, {
      method: "POST",
      headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
      body: new Uint8Array(Buffer.from(body)),
    });
    assert.equal(response.status, 422);
    assert.equal(((await response.json()) as { code: string }).code, code);
  }
  assert.deepEqual(f.storedCandidates(), []);
});

test(
  "git in the relay cannot read the parent's environment, write elsewhere, or inherit variables",
  options,
  async (t) => {
    const f = await fixture(t);
    const target = join(f.root, "escaped");
    const keyFile = join(f.root, "app.pem");
    writeFileSync(keyFile, "dummy-key");
    const wrapper = join(f.root, "probe.sh");
    writeFileSync(
      wrapper,
      `#!/bin/sh\ncat /proc/${process.pid}/environ >/dev/null 2>&1 && echo environ\n(echo x > ${target}) 2>/dev/null && echo wrote\ncat ${keyFile} 2>/dev/null\nls ${f.root} 2>/dev/null\nenv\n`,
      { mode: 0o755 },
    );
    const probe = createGitRunner({
      readable: [wrapper],
      gitPath: wrapper,
      landlockExec: LANDLOCK,
      memoryBytes: GITHUB_RELAY_LIMITS.gitMemoryBytes,
      fileBytes: GITHUB_RELAY_LIMITS.basePackBytes,
      timeoutMs: 10_000,
    });
    process.env.PI_GITHUB_RELAY_TOKEN = RELAY_TOKEN;
    t.after(() => delete process.env.PI_GITHUB_RELAY_TOKEN);
    const result = await probe({ repo: f.root, args: [] });
    const output = result.stdout.toString("utf8");
    assert.match(output, /^GIT_CONFIG_GLOBAL=\/dev\/null$/m);
    assert.doesNotMatch(output, /^environ$|^wrote$/m);
    assert.ok(!output.includes(RELAY_TOKEN));
    assert.doesNotMatch(output, /dummy-key|app\.pem/);
    assert.equal(existsSync(target), false);
  },
);

test("a wrapper that ignores the read restriction is detected", options, async (t) => {
  assert.equal(await restrictsReads(LANDLOCK), true);
  const dir = mkdtempSync(join(tmpdir(), "github-relay-wrapper-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 古いラッパーと同じく、設定を無視して残りの制限だけをかける
  const outdated = join(dir, "u7agent-landlock");
  writeFileSync(outdated, `#!/bin/sh\nunset U7AGENT_LANDLOCK_READ_ROOTS\nexec ${LANDLOCK} "$@"\n`, { mode: 0o755 });
  assert.equal(await restrictsReads(outdated), false);
  assert.equal(await restrictsReads(join(dir, "missing")), false);
});

test("the relay port is never one that the sandbox bash can reach", () => {
  assert.equal(resolveGithubRelayPort(undefined), 9419);
  assert.equal(resolveGithubRelayPort("9500"), 9500);
  for (const port of ["443", "8080", "18000", "18050", "18199", "0", "abc"]) {
    assert.throws(() => resolveGithubRelayPort(port), port);
  }
});

test("recognizes GitHub remotes and secrets without matching ordinary text", () => {
  for (const url of [
    "https://github.com/owner/repo",
    "https://github.com/owner/repo.git",
    "git@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo",
  ]) {
    assert.deepEqual(parseGithubRemote(url), { owner: "owner", repo: "repo" }, url);
  }
  for (const url of [
    "",
    "https://github.com.example.com/o/r",
    "https://x@github.com/o/r",
    "file:///o/r",
    "https://github.com/o",
  ]) {
    assert.equal(parseGithubRemote(url), undefined, url);
  }

  for (const text of [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    `ghs_12345_eyJ${"aB3-".repeat(10)}`,
    `AKIA${"A1".repeat(8)}`,
    `sk-ant-api03-${"aB3_".repeat(10)}`,
    "https://user:long-password@example.com/",
  ]) {
    assert.ok(detectSecretContent(text), text);
  }
  for (const text of [
    "sk-learn の説明",
    "https://user:${PASSWORD}@example.com/",
    "-----BEGIN PUBLIC KEY-----",
    "sha512-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH==",
  ]) {
    assert.equal(detectSecretContent(text), undefined, text);
  }
});
