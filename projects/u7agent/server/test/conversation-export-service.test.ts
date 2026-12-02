// 会話エクスポートのサービス。実サンドボックス (app.request 経由の client) と、スタブの会話ストアを組み合わせ、
// 出力 ZIP の構造・共有フォルダの重複排除・排他・上限・fail-closed を検証する。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sessionUploadsRel, sessionWorkdirRel, workspaceAbs } from "../src/app-paths";
import { composePrompt } from "../src/attachments";
import { ConversationDataLock } from "../src/conversations/data-lock";
import { createConversationExport, type ConversationExportDeps } from "../src/conversations/export-service";
import { DEFAULT_EXPORT_OPTIONS, type ExportOptions } from "../src/conversations/export-plan";
import { createSecretMasker } from "../src/redact";
import { createSandboxToolClient } from "../src/sandbox/client";
import { createSandboxService } from "../src/sandbox/service";
import { openZipEntryStream, readZipArchive } from "../src/sandbox/zip-read";
import type { ConversationDataRow, ConversationExportSnapshot } from "../src/sessions";
import type { SessionEntryLike, SessionMeta } from "../src/session-store";

const TOKEN = "export-service-token-0123456789abcdef";
const SECRET = "sk-live-0123456789abcdef";
const LIMITS = { maxBytes: 1 << 30, maxEntries: 100_000 };

const S1 = "aaaaaaaaaa";
const S2 = "bbbbbbbbbb";
const S3 = "cccccccccc";

function meta(id: string, overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    version: 1,
    id,
    title: `会話 ${id}`,
    createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    lastUsedAt: Date.UTC(2026, 0, 2, 4, 4, 5),
    messageCount: 2,
    agentId: "default",
    agent: { id: "default", name: "既定", description: "", toolNames: [] } as unknown as SessionMeta["agent"],
    promptSnapshot: { agent: "snapshot" },
    ...overrides,
  };
}

function put(root: string, path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

interface Fixture {
  root: string;
  tmp: string;
  lock: ConversationDataLock;
  rows: ConversationDataRow[];
  snapshots: Map<string, ConversationExportSnapshot>;
  build(overrides?: Partial<ConversationExportDeps>): ReturnType<typeof createConversationExport>;
  downloads: string[];
}

function row(root: string, id: string, overrides: Partial<SessionMeta> = {}, owner = id): ConversationDataRow {
  const m = meta(id, owner === id ? overrides : { workdirOwner: owner, ...overrides });
  return {
    id,
    meta: m,
    workdir: sessionWorkdirRel(owner),
    uploads: sessionUploadsRel(id),
    status: "idle",
    cleanupPending: false,
  };
}

function fixtureStore(f: Fixture): ConversationExportDeps["store"] {
  return {
    storeDir: "/store",
    storeError: undefined,
    rootCwd: f.root,
    conversationDataRows: () => f.rows,
    exportSnapshot: async (id) => f.snapshots.get(id),
  };
}

function fixture(options: { capabilities?: string[]; limits?: { bytes: number; entries: number } } = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "u7agent-export-root-"));
  const tmp = mkdtempSync(join(tmpdir(), "u7agent-export-tmp-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const downloads: string[] = [];
  const client = createSandboxToolClient({
    baseUrl: "http://sandbox.test",
    token: TOKEN,
    fetchImpl: (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const target = String(url);
      if (target.includes("/v1/files/download?")) downloads.push(target);
      return service.app.request(target, init);
    }) as typeof fetch,
  });

  // S1: 添付つきの単独会話。S2 と S3 は同じ作業フォルダ (S2 が持ち主) を共有する
  put(root, `${sessionWorkdirRel(S1)}/hello.txt`, "hello");
  put(root, `${sessionWorkdirRel(S1)}/node_modules/dep/index.js`, "excluded");
  put(root, `${sessionUploadsRel(S1)}/a.png`, "png");
  put(root, `${sessionWorkdirRel(S2)}/shared.txt`, "shared");

  const rows = [row(root, S1), row(root, S2), row(root, S3, {}, S2)];
  const attachmentNote = composePrompt("これを見て", [workspaceAbs(root, `${sessionUploadsRel(S1)}/a.png`)]);
  const entries = (text: string): SessionEntryLike[] => [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "t",
      message: { role: "user", content: text, timestamp: 1 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "t",
      message: { role: "assistant", content: [{ type: "text", text: `鍵は ${SECRET} です` }], timestamp: 2 },
    },
  ];
  const snapshots = new Map<string, ConversationExportSnapshot>(
    rows.map((item) => [
      item.id,
      { meta: item.meta, entries: entries(item.id === S1 ? attachmentNote : `${item.id} の本文`), unsent: [] },
    ]),
  );
  const lock = new ConversationDataLock();
  const base: ConversationExportDeps = {
    store: {
      storeDir: "/store",
      storeError: undefined,
      rootCwd: root,
      conversationDataRows: () => rows,
      exportSnapshot: async (id) => snapshots.get(id),
    },
    listSpaces: () => [{ id: "default", name: "既定", createdAt: 0 }],
    workspace: client,
    capabilities: { getCapabilities: async () => options.capabilities ?? ["no-follow-parents-v1"] },
    archiveExcludeNames: () => ["node_modules"],
    buildMasker: () => createSecretMasker([SECRET]),
    lock,
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
    tmpRoot: tmp,
    ...(options.limits ? { limits: options.limits } : {}),
  };
  return {
    root,
    tmp,
    lock,
    rows,
    snapshots,
    downloads,
    build: (overrides = {}) => createConversationExport({ ...base, ...overrides }),
  };
}

async function collect(body: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

interface Unzipped {
  names: string[];
  text(name: string): Promise<string>;
}

async function unzip(body: ReadableStream<Uint8Array>, dir: string): Promise<Unzipped> {
  const path = join(dir, `out-${Math.random().toString(16).slice(2)}.zip`);
  await writeFile(path, await collect(body));
  const archive = await readZipArchive(path, LIMITS);
  return {
    names: archive.entries.map((entry) => entry.name),
    async text(name) {
      const entry = archive.entries.find((candidate) => candidate.name === name);
      assert.ok(entry, `${name} がエントリにある`);
      const chunks: Buffer[] = [];
      for await (const chunk of openZipEntryStream({ archive: path, entry, dataLimit: archive.dataLimit })) {
        chunks.push(Buffer.from(chunk as Buffer));
      }
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

const ALL: { kind: "all"; options: ExportOptions } = { kind: "all", options: DEFAULT_EXPORT_OPTIONS };
const signal = () => new AbortController().signal;

function sessionDir(names: string[], id: string): string {
  const found = names.find((name) => name.endsWith(`_${id}/conversation.md`));
  assert.ok(found, `${id} の会話フォルダがある`);
  return found.slice(0, -"conversation.md".length);
}

test("一括エクスポートは、スペース別の会話フォルダ・INDEX・manifest を持つ ZIP を返し、秘密値をマスクする", async () => {
  const f = fixture();
  const { body, fileName } = await f.build().exportZip(ALL, signal());
  assert.match(fileName, /^u7agent-conversations-\d{4}-\d{2}-\d{2}\.zip$/);
  const zip = await unzip(body, f.tmp);

  assert.ok(zip.names.includes("INDEX.md"));
  assert.ok(zip.names.includes("manifest.json"));
  const dir = sessionDir(zip.names, S1);
  assert.match(dir, /^spaces\/default\/sessions\/20260102-\d{4}_.+_aaaaaaaaaa\/$/);
  assert.ok(zip.names.includes(`${dir}meta.json`));
  assert.ok(zip.names.includes(`${dir}workspace/hello.txt`));
  assert.ok(zip.names.includes(`${dir}attachments/a.png`));

  const conversation = await zip.text(`${dir}conversation.md`);
  assert.doesNotMatch(conversation, new RegExp(SECRET));
  assert.match(conversation, /REDACTED/);
  assert.match(conversation, /\(attachments\/a\.png\)/, "同梱した添付は相対リンクになる");

  // `.u7agent` 配下の読み出しは、親の symlink を辿らない指定を必ず付ける
  assert.ok(f.downloads.length > 0);
  assert.ok(f.downloads.every((url) => url.includes("noFollowParents=true")));

  const manifest = JSON.parse(await zip.text("manifest.json")) as Record<string, unknown>;
  assert.equal(manifest.kind, "conversations");
  assert.equal((manifest.counts as { conversations: number }).conversations, 3);
});

test("タイトルに含まれる秘密値は、フォルダ名・INDEX・保存名・見積りへも出さない", async () => {
  const f = fixture();
  (f.rows[0] as ConversationDataRow).meta.title = `鍵 ${SECRET} の件`;
  const exporter = f.build();

  const { body } = await exporter.exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  assert.ok(
    zip.names.every((name) => !name.includes(SECRET)),
    "エントリ名に秘密値を含めない",
  );
  const index = await zip.text("INDEX.md");
  assert.doesNotMatch(index, new RegExp(SECRET));
  assert.match(index, /REDACTED/);

  const single = { kind: "session", id: S1, spaceId: "default", options: DEFAULT_EXPORT_OPTIONS } as const;
  const { fileName } = await exporter.exportZip(single, signal());
  assert.doesNotMatch(fileName, new RegExp(SECRET));
  const checked = await exporter.check({ ...single, options: { ...DEFAULT_EXPORT_OPTIONS, includeProjects: false } });
  assert.doesNotMatch(JSON.stringify(checked), new RegExp(SECRET));
});

test("プロジェクト名・スペース名に含まれる秘密値も、フォルダ名・INDEX・見積りのラベルへ出さない", async () => {
  const f = fixture();
  put(f.root, "proj/readme.txt", "project file");
  const first = f.rows[0] as ConversationDataRow;
  first.meta.projectCwd = "proj";
  first.meta.projectName = `案件 ${SECRET}`;
  first.meta.spaceId = "space-aaaaaaaaaaaaaaaa";
  const exporter = f.build({
    listSpaces: () => [
      { id: "default", name: "既定", createdAt: 0 },
      { id: "space-aaaaaaaaaaaaaaaa", name: `部署 ${SECRET}`, createdAt: 1 },
    ],
  });
  const options = { ...DEFAULT_EXPORT_OPTIONS, includeProjects: true };

  const { body } = await exporter.exportZip({ kind: "all", options }, signal());
  const zip = await unzip(body, f.tmp);
  assert.ok(
    zip.names.every((name) => !name.includes(SECRET)),
    "エントリ名に秘密値を含めない",
  );
  assert.ok(
    zip.names.some((name) => name.startsWith("projects/") && name.endsWith("/readme.txt")),
    "プロジェクトのフォルダは同梱する",
  );
  assert.doesNotMatch(await zip.text("INDEX.md"), new RegExp(SECRET));
  const checked = await exporter.check({ kind: "all", options });
  assert.doesNotMatch(JSON.stringify(checked), new RegExp(SECRET));
});

test("一括では、読み出せなかった履歴フォルダを manifest の警告に ID つきで残し、単一では残さない", async () => {
  const f = fixture();
  const storeDir = mkdtempSync(join(tmpdir(), "u7agent-export-store-"));
  for (const name of [S1, S2, S3, "bbbbbbbbbc", ".fork-tmp", "not-an-id"]) mkdirSync(join(storeDir, name));
  const exporter = f.build({ store: { ...fixtureStore(f), storeDir } });

  const { body } = await exporter.exportZip(ALL, signal());
  const manifest = JSON.parse(await (await unzip(body, f.tmp)).text("manifest.json")) as { warnings: string[] };
  const warning = manifest.warnings.find((text) => text.includes("読み出せない履歴フォルダ"));
  assert.ok(warning, "警告がある");
  assert.match(warning, /1 件/);
  assert.match(warning, /bbbbbbbbbc/);
  assert.doesNotMatch(warning, /\.fork-tmp|not-an-id/, "履歴フォルダの形をしていない名前は数えない");

  const single = { kind: "session", id: S1, spaceId: "default", options: DEFAULT_EXPORT_OPTIONS } as const;
  const { body: one } = await exporter.exportZip(single, signal());
  assert.ok(!(await unzip(one, f.tmp)).names.includes("manifest.json"), "単一には manifest も警告もない");
});

test("送出は見積りと同じ計画を使い、マスカーの構築もサンドボックスの機能確認も 1 回で済ませる", async () => {
  const f = fixture();
  let maskers = 0;
  let capabilityChecks = 0;
  const exporter = f.build({
    buildMasker: () => {
      maskers += 1;
      return createSecretMasker([SECRET]);
    },
    capabilities: {
      getCapabilities: async () => {
        capabilityChecks += 1;
        return ["no-follow-parents-v1"];
      },
    },
  });
  await exporter.exportZip(ALL, signal());
  assert.equal(maskers, 1);
  assert.equal(capabilityChecks, 1);
});

test("除外設定は作業フォルダにだけ効き、一時ディレクトリは出力後に残らない", async () => {
  const f = fixture();
  const { body } = await f.build().exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  assert.equal(
    zip.names.some((name) => name.includes("node_modules")),
    false,
  );
  const leftovers = readdirSync(f.tmp).filter((name) => name.startsWith("u7agent-export-"));
  assert.deepEqual(leftovers, [], "フォルダ 1 件ごとの一時ディレクトリは finally で消える");
});

test("分岐で共有する作業フォルダは shared/ へ 1 回だけ格納し、各会話から相対リンクで結ぶ", async () => {
  const f = fixture();
  const { body } = await f.build().exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  assert.equal(zip.names.filter((name) => name.endsWith("/shared.txt")).length, 1);
  assert.ok(zip.names.includes(`shared/workspaces/${S2}/shared.txt`));
  const child = await zip.text(`${sessionDir(zip.names, S3)}conversation.md`);
  assert.match(child, /\(\.\.\/\.\.\/\.\.\/\.\.\/shared\/workspaces\/bbbbbbbbbb\/\)/);
});

test("フォルダが無い会話 (404) は警告なしで飛ばし、会話自体は出力する", async () => {
  const f = fixture();
  const { body } = await f.build().exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  assert.ok(zip.names.includes(`${sessionDir(zip.names, S3)}meta.json`));
  assert.equal(
    zip.names.some((name) => name.includes(`${S3}/attachments`)),
    false,
  );
});

test("単一エクスポートは会話フォルダを作らずトップへ置き、実行中の会話は 409 にする", async () => {
  const f = fixture();
  const exporter = f.build();
  const { body, fileName } = await exporter.exportZip(
    { kind: "session", id: S1, spaceId: "default", options: DEFAULT_EXPORT_OPTIONS },
    signal(),
  );
  assert.match(fileName, /^20260102-\d{4}_.+_aaaaaaaaaa\.zip$/);
  const zip = await unzip(body, f.tmp);
  assert.ok(zip.names.includes("conversation.md"));
  assert.ok(zip.names.includes("meta.json"));
  assert.ok(zip.names.includes("workspace/hello.txt"));
  assert.equal(zip.names.includes("manifest.json"), false);

  (f.rows[0] as ConversationDataRow).status = "running";
  await assert.rejects(
    exporter.exportZip({ kind: "session", id: S1, spaceId: "default", options: DEFAULT_EXPORT_OPTIONS }, signal()),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === "busy",
  );
  assert.equal(f.lock.busy, false, "失敗した要求は排他を残さない");
  await assert.rejects(
    exporter.exportZip(
      { kind: "session", id: "dddddddddd", spaceId: "default", options: DEFAULT_EXPORT_OPTIONS },
      signal(),
    ),
    (error: { statusCode?: number }) => error.statusCode === 404,
  );
});

test("一括では実行中の会話も直近の確定内容で出し、その旨を警告に残す", async () => {
  const f = fixture();
  (f.rows[0] as ConversationDataRow).status = "running";
  const { body } = await f.build().exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  const dir = sessionDir(zip.names, S1);
  const exported = JSON.parse(await zip.text(`${dir}meta.json`)) as { exportWarnings?: string[] };
  assert.ok(exported.exportWarnings?.some((message) => message.includes("実行中")));
});

test("排他は ZIP の送出が終わるまで保持し、読み手が切断すると一時領域ごと解放する", async () => {
  const f = fixture();
  const exporter = f.build();
  const { body } = await exporter.exportZip(ALL, signal());
  assert.equal(f.lock.busy, true);
  await assert.rejects(exporter.exportZip(ALL, signal()), (error: { statusCode?: number; code?: string }) => {
    return error.statusCode === 409 && error.code === "busy";
  });
  const reader = body.getReader();
  await reader.read();
  await reader.cancel();
  // cancel は非同期に generator を畳む。解放を待ってから確かめる
  for (let attempt = 0; attempt < 50 && f.lock.busy; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(f.lock.busy, false);
  assert.deepEqual(
    readdirSync(f.tmp).filter((name) => name.startsWith("u7agent-export-")),
    [],
  );
});

test("リクエストの abort でも排他を解放する", async () => {
  const f = fixture();
  const controller = new AbortController();
  const { body } = await f.build().exportZip(ALL, controller.signal);
  controller.abort();
  void body;
  for (let attempt = 0; attempt < 50 && f.lock.busy; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(f.lock.busy, false);
});

test("check は排他を取らず、全削除の実行中だけ 409 にする", async () => {
  const f = fixture();
  const exporter = f.build();
  const result = await exporter.check(ALL, signal());
  assert.equal(result.conversations, 3);
  assert.equal(f.lock.busy, false);
  assert.ok(result.bytes > 0);
  assert.ok(result.folders.some((folder) => folder.kind === "workspace"));
  // 添付は 1 会話の分だけ (S2 / S3 には無い)
  assert.equal(result.folders.filter((folder) => folder.kind === "uploads").length, 1);

  const release = f.lock.tryAcquire("reset");
  assert.ok(release);
  await assert.rejects(exporter.check(ALL, signal()), (error: { statusCode?: number }) => error.statusCode === 409);
  release();

  // エクスポートの実行中は、check を止めない (画面の見積りを妨げない)
  const running = await exporter.exportZip(ALL, signal());
  await exporter.check(ALL, signal());
  await running.body.cancel();
});

test("check は含めないカテゴリを問い合わせない", async () => {
  const f = fixture();
  const checked: string[] = [];
  const exporter = f.build({
    workspace: {
      checkDownload: async (path) => {
        checked.push(path);
        return { kind: "archive", name: "x.zip", bytes: 1, entries: 0, skipped: [] };
      },
      downloadEntry: async () => {
        throw new Error("check は本文を取得しない");
      },
    },
  });
  await exporter.check({ kind: "all", options: { ...DEFAULT_EXPORT_OPTIONS, includeAttachments: false } }, signal());
  assert.equal(
    checked.some((path) => path.includes("uploads")),
    false,
  );
  assert.ok(checked.some((path) => path.includes(S1)));
});

test("上限を超える見積りはフォルダ別の内訳つきの 413 にする", async () => {
  const f = fixture({ limits: { bytes: 3, entries: 50_000 } });
  await assert.rejects(f.build().exportZip(ALL, signal()), (error: { statusCode?: number; folders?: unknown[] }) => {
    return error.statusCode === 413 && Array.isArray(error.folders) && error.folders.length > 0;
  });
  assert.equal(f.lock.busy, false);
  assert.deepEqual(f.downloads, [], "超過が分かった時点で本文を取得しない");
});

test("サンドボックスが no-follow-parents を持たないときは .u7agent を読まずに 503 で止める (fail-closed)", async () => {
  const f = fixture({ capabilities: [] });
  await assert.rejects(f.build().exportZip(ALL, signal()), (error: { statusCode?: number }) => {
    return error.statusCode === 503;
  });
  assert.deepEqual(f.downloads, []);
  assert.equal(f.lock.busy, false);
});

test("機能の確認が失敗しても 503 で止める", async () => {
  const f = fixture();
  const exporter = f.build({
    capabilities: {
      getCapabilities: async () => {
        throw new Error("unreachable");
      },
    },
  });
  await assert.rejects(exporter.exportZip(ALL, signal()), (error: { statusCode?: number }) => error.statusCode === 503);
});

test("会話ストアを使えないときは 503 にする", async () => {
  const f = fixture();
  const exporter = f.build({
    store: {
      storeDir: null,
      storeError: undefined,
      rootCwd: f.root,
      conversationDataRows: () => f.rows,
      exportSnapshot: async () => undefined,
    },
  });
  await assert.rejects(exporter.check(ALL, signal()), (error: { statusCode?: number }) => error.statusCode === 503);
});

test("追加スペースではプロジェクトの同梱を 400 にする", async () => {
  const f = fixture();
  await assert.rejects(
    f.build().check(
      {
        kind: "space",
        spaceId: "space-0123456789abcdef",
        options: { ...DEFAULT_EXPORT_OPTIONS, includeProjects: true },
      },
      signal(),
    ),
    (error: { statusCode?: number }) => error.statusCode === 400,
  );
});

test("壊れた会話ログは本文の代わりに注記と警告を残し、manifest にも載せる", async () => {
  const f = fixture();
  f.snapshots.set(S1, {
    meta: (f.rows[0] as ConversationDataRow).meta,
    entries: [],
    damagedReason: "unexpected token",
    unsent: [],
  });
  const { body } = await f.build().exportZip(ALL, signal());
  const zip = await unzip(body, f.tmp);
  const dir = sessionDir(zip.names, S1);
  assert.match(await zip.text(`${dir}conversation.md`), /壊れて/);
  const manifest = JSON.parse(await zip.text("manifest.json")) as { warnings: string[] };
  assert.ok(manifest.warnings.some((message) => message.includes(S1)));
});
