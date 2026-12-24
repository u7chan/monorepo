// 作業フォルダを指定した会話。フォルダは会話ごとに独立するため、同じフォルダを使う形 (旧形式の分岐) や
// 固定のパスが要るテストだけが、作成後の record を差し替えて再現する。

import assert from "node:assert/strict";
import type { SessionRecord } from "../src/session-record";
import type { SessionStore } from "../src/sessions";

export async function createSessionAt(store: SessionStore, workdir: string): Promise<SessionRecord> {
  const { id } = await store.create();
  const record = store.get(id);
  assert.ok(record);
  record.workdir = workdir;
  return record;
}
