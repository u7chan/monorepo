import { randomBytes } from "node:crypto";
import type { AppDb } from "./app-db";
import { busyError, httpError } from "./http";
import { normalizeReorderIds } from "./reorder-ids";
import type { Space } from "./schema";

export const DEFAULT_SPACE_ID = "default";
export const DEFAULT_SPACE: Space = { id: DEFAULT_SPACE_ID, name: "既定", createdAt: 0 };

export function isSpaceId(value: unknown): value is string {
  return typeof value === "string" && (value === DEFAULT_SPACE_ID || /^space-[0-9a-f]{16}$/.test(value));
}

export function spaceIdOf(value: unknown): string {
  if (value === undefined) return DEFAULT_SPACE_ID;
  if (!isSpaceId(value)) throw httpError(400, "スペース ID が不正です");
  return value;
}

export class SpaceStore {
  /** 削除を進めている id。削除中はそのスペースへの scoped API を読み取りも含めて 404 にする */
  #deleting = new Set<string>();
  /**
   * 会話データの全削除の実行中。`#deleting` (対象を 404 にして存在を隠す) とは別で、スペースの作成・改名・
   * 並べ替え・削除だけを 409 にする。読み取りと既存の会話の解決は止めない (削除の途中でも画面が壊れない)。
   */
  #resetting = false;

  constructor(private readonly db: AppDb) {}

  /** 全削除の開始。解除関数を返す (二重に呼んでも 1 回だけ効く) */
  beginReset(): () => void {
    if (this.#resetting) throw busyError("会話データを削除しています");
    this.#resetting = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#resetting = false;
    };
  }

  #assertNotResetting(): void {
    if (this.#resetting) throw busyError("会話データを削除しています。完了してからやり直してください");
  }

  list(): Space[] {
    return [DEFAULT_SPACE, ...this.db.listSpaces()];
  }

  /**
   * 削除の claim を取る。同期で取り、二重削除 (409) を DB 読みより先に返す。claim 済みの id は
   * `require` が 404 にするため、存在確認はここで行う。
   */
  claim(value: unknown): string {
    this.#assertNotResetting();
    const id = spaceIdOf(value);
    if (id === DEFAULT_SPACE_ID) throw httpError(400, "既定スペースは削除できません");
    if (this.#deleting.has(id)) throw httpError(409, "スペースを削除しています");
    this.#deleting.add(id);
    try {
      if (!this.db.listSpaces().some((space) => space.id === id)) {
        throw httpError(404, "スペースが見つかりません");
      }
    } catch (error) {
      this.#deleting.delete(id);
      throw error;
    }
    return id;
  }

  release(id: string): void {
    this.#deleting.delete(id);
  }

  require(value: unknown): string {
    const id = spaceIdOf(value);
    // 削除中は読み取りも含めて 404 にする (削除の最中に同じスペースへ会話が作られる窓を閉じる)
    if (this.#deleting.has(id)) throw httpError(404, "スペースが見つかりません");
    // 既定スペースの停止・削除は DB 障害時にも塞がない。
    if (id !== DEFAULT_SPACE_ID && !this.db.listSpaces().some((space) => space.id === id)) {
      throw httpError(404, "スペースが見つかりません");
    }
    return id;
  }

  create(name: string): Space {
    this.#assertNotResetting();
    const space = { id: `space-${randomBytes(8).toString("hex")}`, name, createdAt: Date.now() };
    this.db.insertSpace(space);
    return space;
  }

  /**
   * 追加スペースの表示名を変える。並べ替え・削除と同じく既定スペースは DB を読む前に 400 にし、
   * 削除中・未知は 404 にする。id・作成日時・並びは変えない (docs/api.md#スペース)。
   */
  rename(value: unknown, name: string): Space {
    this.#assertNotResetting();
    const id = spaceIdOf(value);
    if (id === DEFAULT_SPACE_ID) throw httpError(400, "既定スペースの名前は変更できません");
    if (this.#deleting.has(id)) throw httpError(404, "スペースが見つかりません");
    const current = this.db.listSpaces().find((space) => space.id === id);
    if (!current || !this.db.renameSpace(id, name)) throw httpError(404, "スペースが見つかりません");
    return { ...current, name };
  }

  reorder(ids: readonly string[]): Space[] {
    this.#assertNotResetting();
    // 既定スペースは DB に保存せず、list() が先頭に置く。
    const currentIds = this.db.listSpaces().map((space) => space.id);
    this.db.reorderSpaces(normalizeReorderIds(currentIds, ids));
    return this.list();
  }
}
