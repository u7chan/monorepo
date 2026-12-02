/**
 * 会話データ操作 (エクスポート本体・全削除・スペースの削除) の排他。1 つだけが動き、競合は呼び出し側が 409 `busy` にする。
 * エクスポートはレスポンスの送出が終わるまで、削除は完了まで保持する (どちらも会話データを読み続ける / 消し続けるため)。
 */
export type ConversationDataOperation = "export" | "reset" | "space-delete";

export class ConversationDataLock {
  #holder: ConversationDataOperation | undefined;

  /** 取れたら解放関数 (何度呼んでも 1 回だけ効く)。他の操作が動いていれば undefined */
  tryAcquire(operation: ConversationDataOperation): (() => void) | undefined {
    if (this.#holder !== undefined) return undefined;
    this.#holder = operation;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#holder = undefined;
    };
  }

  /** `export/check` は排他を取らず、全削除の実行中だけを断る */
  get resetting(): boolean {
    return this.#holder === "reset";
  }

  get busy(): boolean {
    return this.#holder !== undefined;
  }
}
