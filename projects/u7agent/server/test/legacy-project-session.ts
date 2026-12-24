// 過去のプロジェクト会話 (meta.projectCwd を持つ会話)。作る入口はもう無いため、保存済みの形へ書き換えて再現する。

import assert from "node:assert/strict";
import { posix } from "node:path";
import type { SessionRecord } from "../src/session-record";
import { writeSessionMeta } from "../src/session-store";
import type { SessionStore } from "../src/sessions";

export async function toLegacyProjectSession(
  store: SessionStore,
  id: string,
  projectCwd: string,
  projectName = posix.basename(projectCwd),
): Promise<SessionRecord> {
  const record = await store.resolve(id);
  assert.ok(record, `session not found: ${id}`);
  Object.assign(record, { projectCwd, projectName, workdir: projectCwd });
  record.meta = { ...record.meta, projectCwd, projectName };
  if (store.storeDir) await writeSessionMeta(store.storeDir, record.meta);
  return record;
}

export async function createLegacyProjectSession(
  store: SessionStore,
  projectCwd: string,
  projectName?: string,
): Promise<SessionRecord> {
  const { id } = await store.create();
  return toLegacyProjectSession(store, id, projectCwd, projectName);
}
