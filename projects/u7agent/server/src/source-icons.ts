/** 送信元のアイコンの登録と配信 (契約と上限の理由は docs/source-icons.md)。 */
import { decodeIconDataUrl } from "./agent-icon";
import type { AppDb } from "./app-db";
import { httpError } from "./http";
import { normalizeSourceLabel, SOURCE_ID_PATTERN } from "./message-source";

export const SOURCE_ICON_MAX_BYTES = 8 * 1024;
export const SOURCE_ICONS_MAX = 256;

export interface SourceIconRow {
  id: string;
  label: string | null;
  mime: string;
  data: Uint8Array;
  updatedAt: number;
}

export type SourceIconsService = ReturnType<typeof createSourceIconsService>;

export function createSourceIconsService(db: AppDb) {
  const checkedId = (id: string): string => {
    if (!SOURCE_ID_PATTERN.test(id)) throw httpError(400, "Source icon id must match [a-z0-9]{1,32}");
    return id;
  };
  return {
    get: (id: string): SourceIconRow | undefined => db.getSourceIcon(checkedId(id)),
    put(id: string, input: { icon: string; label?: unknown }): void {
      checkedId(id);
      const { mime, bytes } = decodeIconDataUrl(input.icon, SOURCE_ICON_MAX_BYTES);
      // 満杯でも登録済みの差し替えは通す (新しい id だけを断る)
      if (db.getSourceIcon(id) === undefined && db.countSourceIcons() >= SOURCE_ICONS_MAX) {
        throw httpError(413, `At most ${SOURCE_ICONS_MAX} source icons can be stored`);
      }
      const label = normalizeSourceLabel(input.label) ?? null;
      db.upsertSourceIcon({ id, label, mime, data: bytes, updatedAt: Date.now() });
    },
    remove(id: string): void {
      db.deleteSourceIcon(checkedId(id));
    },
  };
}
