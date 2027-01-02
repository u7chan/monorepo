// 投稿の送信元 (source) の受理・配信・再起動後の復元を HTTP から検証する。実 API は使わない。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { maskedSource, normalizeMessageSource } from "../src/message-source";
import { createSecretMasker, REDACTED } from "../src/redact";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import { sessionJsonlPath, sessionSendsPath } from "../src/session-store";
import { jsonBody, jsonPost } from "./http-helpers";
import { asPiBff, createStubPi, waitFor, type StubPiOptions } from "./stub-pi";

const MUSE = { kind: "relay", id: "ab12cd34", label: "Muse" } as const;

async function withStore(run: (storeDir: string) => Promise<void>): Promise<void> {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-source-"));
  try {
    await run(storeDir);
  } finally {
    await rm(storeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function openBff(storeDir: string, options: StubPiOptions = {}) {
  const bff = await createBffApp({
    cwd: "/tmp/project",
    sessionStoreDir: storeDir,
    pi: asPiBff(createStubPi(options)),
    workspace: {
      createDir: async (path: string) => ({ path }),
      listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
    } as unknown as SandboxWorkspaceClient,
  });
  const send = (id: string, body: Record<string, unknown>) =>
    bff.app.request(`/api/sessions/${id}/messages`, jsonPost(body));
  const userItems = async (id: string): Promise<any[]> => {
    const page = await jsonBody(bff.app.request(`/api/sessions/${id}/history`));
    return page.items.filter((item: any) => item.role === "user");
  };
  const payload = (id: string): Promise<any> => jsonBody(bff.app.request(`/api/sessions/${id}`));
  const create = async (): Promise<string> =>
    (await jsonBody(bff.app.request("/api/sessions", jsonPost({})))).sessionId as string;
  const settled = (id: string) =>
    waitFor(() => bff.store.statusOf(bff.store.get(id)!) === "completed", 3000, "run completion");
  return { bff, send, userItems, payload, create, settled };
}

test("不正な送信元は項目ごとに落とし、表示名から制御文字と bidi 制御文字を除く", () => {
  assert.deepEqual(normalizeMessageSource(MUSE), MUSE);
  for (const invalid of [undefined, null, "relay", [], { kind: "user", id: "a" }]) {
    assert.equal(normalizeMessageSource(invalid), undefined);
  }
  assert.deepEqual(normalizeMessageSource({ kind: "relay", id: "../x", label: 1 }), { kind: "relay" });
  assert.deepEqual(normalizeMessageSource({ kind: "relay", label: " A\n\u202eB\u2066 " }), {
    kind: "relay",
    label: "A  B",
  });
  assert.deepEqual(normalizeMessageSource({ kind: "relay", label: "\u200e\n" }), { kind: "relay" });
  assert.equal(normalizeMessageSource({ kind: "relay", label: "👩‍💻" })?.label, "👩‍💻", "絵文字の連結は壊さない");
  assert.equal(
    normalizeMessageSource({ kind: "relay", label: "😀".repeat(70) })?.label,
    "😀".repeat(64),
    "サロゲートペアの途中で切らない",
  );
});

test("表示名に秘密値が入っていても配信ではマスクする", () => {
  const secret = "example-secret-value-123456";
  const masked = maskedSource({ ...MUSE, label: `Muse ${secret}` }, createSecretMasker([secret]));
  assert.equal(masked?.source.label, `Muse ${REDACTED}`);
});

test("送信元は run_start・履歴・payload に載り、再起動後も復元される", async () => {
  await withStore(async (storeDir) => {
    const first = await openBff(storeDir, { chunkDelayMs: 1 });
    const id = await first.create();
    assert.equal((await first.send(id, { text: "外からの依頼", source: MUSE })).status, 202);
    await first.settled(id);
    assert.equal((await first.send(id, { text: "画面からの依頼" })).status, 202);
    await first.settled(id);

    const starts = first.bff.store.get(id)!.events.filter((entry) => entry.type === "run_start");
    assert.deepEqual(
      starts.map((entry) => (entry.data as { source?: unknown }).source),
      [MUSE, undefined],
    );
    assert.deepEqual(
      (await first.userItems(id)).map((item) => item.source),
      [MUSE, undefined],
    );
    await first.bff.store.flush(first.bff.store.get(id)!);
    await first.bff.close();

    const second = await openBff(storeDir);
    try {
      assert.deepEqual(
        (await second.userItems(id)).map((item) => item.source),
        [MUSE, undefined],
      );
      assert.deepEqual(
        (await second.payload(id)).messages
          .filter((message: any) => message.role === "user")
          .map((message: any) => message.source),
        [MUSE, undefined],
      );
    } finally {
      await second.bff.close();
    }
  });
});

test("送信元の形が違っても投稿は受理する", async () => {
  await withStore(async (storeDir) => {
    const { bff, send, userItems, create, settled } = await openBff(storeDir, { chunkDelayMs: 1 });
    try {
      const id = await create();
      assert.equal((await send(id, { text: "文字列の送信元", source: "relay" })).status, 202);
      await settled(id);
      assert.equal((await send(id, { text: "不正な id", source: { ...MUSE, id: "A/B" } })).status, 202);
      await settled(id);
      assert.deepEqual(
        (await userItems(id)).map((item) => item.source),
        [undefined, { kind: "relay", label: "Muse" }],
      );
    } finally {
      await bff.close();
    }
  });
});

test("待機した送信の送信元は queued と pendingSends に載り、再起動後の再送でも要求側の値に置き換わらない", async () => {
  await withStore(async (storeDir) => {
    const first = await openBff(storeDir, { chunkDelayMs: 200, steering: false });
    const id = await first.create();
    await first.send(id, { text: "実行中の依頼" });
    const queued = await jsonBody(first.send(id, { text: "待機する依頼", source: MUSE }));
    assert.equal(queued.queued, true);
    const event = first.bff.store.get(id)!.events.find((entry) => entry.type === "queued");
    assert.deepEqual((event!.data as { source?: unknown }).source, MUSE);
    const pending = (await first.payload(id)).pendingSends.find((item: any) => item.sendId === queued.sendId);
    assert.deepEqual(pending.source, MUSE);
    await first.bff.close();

    const second = await openBff(storeDir, { chunkDelayMs: 1 });
    try {
      const unsent = (await second.payload(id)).pendingSends.find((item: any) => item.sendId === queued.sendId);
      assert.deepEqual([unsent.state, unsent.source], ["unsent", MUSE]);
      const resent = await second.send(id, {
        resendSendId: queued.sendId,
        source: { kind: "relay", id: "other", label: "別の送信元" },
      });
      assert.equal(resent.status, 202);
      await second.settled(id);
      const item = (await second.userItems(id)).find((candidate) => candidate.sendId === queued.sendId);
      assert.deepEqual(item.source, MUSE);
    } finally {
      await second.bff.close();
    }
  });
});

test("実行中に注入された追加入力は、開始送信ではなく自分の送信元を持つ", async () => {
  await withStore(async (storeDir) => {
    const { bff, send, userItems, create, settled } = await openBff(storeDir, { chunkDelayMs: 30 });
    try {
      const id = await create();
      await send(id, { text: "画面からの依頼" });
      await waitFor(() => bff.store.get(id)!.run?.initialInjected === true, 3000, "initial injection");
      await send(id, { text: "外からの追加", source: MUSE });
      await waitFor(() => bff.store.get(id)!.queue.length === 0, 3000, "queue drained");
      await settled(id);
      assert.deepEqual(
        (await userItems(id)).map((item) => [item.text, item.source]),
        [
          ["画面からの依頼", undefined],
          ["外からの追加", MUSE],
        ],
      );
    } finally {
      await bff.close();
    }
  });
});

test("リレー経由の投稿を画面から送り直すと、送信元は付かない", async () => {
  await withStore(async (storeDir) => {
    const { bff, send, userItems, create, settled } = await openBff(storeDir, { chunkDelayMs: 1 });
    try {
      const id = await create();
      const sent = await jsonBody(send(id, { text: "外からの依頼", source: MUSE }));
      await settled(id);
      await bff.store.flush(bff.store.get(id)!);
      assert.equal((await send(id, { text: "直した依頼", replaceSendId: sent.sendId })).status, 202);
      await settled(id);
      assert.deepEqual(
        (await userItems(id)).map((item) => [item.text, item.source]),
        [["直した依頼", undefined]],
      );
    } finally {
      await bff.close();
    }
  });
});

test("保存ファイルの壊れた送信元は読み込みで落とし、履歴と未送信は残す", async () => {
  await withStore(async (storeDir) => {
    const first = await openBff(storeDir, { chunkDelayMs: 1 });
    const id = await first.create();
    await first.send(id, { text: "外からの依頼", source: MUSE });
    await first.settled(id);
    await first.bff.store.flush(first.bff.store.get(id)!);
    await first.bff.close();

    const path = sessionJsonlPath(id, storeDir);
    const jsonl = await readFile(path, "utf8");
    assert.ok(jsonl.includes('"u7agentSource":{"kind":"relay","id":"ab12cd34"'), "前提: entry に注記がある");
    await writeFile(path, jsonl.replace('"id":"ab12cd34"', '"id":"../../x"'));
    const unsent = [{ sendId: "send-x", text: "残った依頼", at: 1, source: { kind: "unknown" } }];
    await writeFile(sessionSendsPath(id, storeDir), JSON.stringify({ unsent }));

    const second = await openBff(storeDir);
    try {
      assert.deepEqual(
        (await second.userItems(id)).map((item) => item.source),
        [{ kind: "relay", label: "Muse" }],
      );
      const pending = (await second.payload(id)).pendingSends;
      assert.deepEqual(
        pending.map((item: any) => [item.text, item.source]),
        [["残った依頼", undefined]],
      );
    } finally {
      await second.bff.close();
    }
  });
});
