/** 公開の記録の保存。書き込みの前後の段階を、停止や電源断の後も読めるように同期する。 */
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";

export interface RecordFiles<T extends { id: string }> {
  load(): Promise<T[]>;
  save(record: T): Promise<void>;
  remove(id: string): Promise<void>;
}

export function createRecordFiles<T extends { id: string }>(dir: string, schema: z.ZodType<T>): RecordFiles<T> {
  const pathOf = (id: string) => join(dir, `${id}.json`);
  return {
    async load() {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const records: T[] = [];
      for (const name of await readdir(dir)) {
        if (name.endsWith(".tmp")) await rm(join(dir, name), { force: true });
        if (!name.endsWith(".json")) continue;
        const text = await readFile(join(dir, name), "utf8");
        try {
          records.push(schema.parse(JSON.parse(text)));
        } catch {
          console.error(`[u7agent-github-relay] 公開の記録を読めません: ${name}`);
        }
      }
      return records;
    },

    async save(record) {
      const temporary = `${pathOf(record.id)}.tmp`;
      const file = await open(temporary, "w", 0o600);
      try {
        await file.writeFile(`${JSON.stringify(record)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, pathOf(record.id));
      // rename は、ディレクトリを同期するまで電源断で失われ得る
      const parent = await open(dir, "r");
      await parent.sync().finally(() => parent.close());
    },

    remove: (id) => rm(pathOf(id), { force: true }),
  };
}
