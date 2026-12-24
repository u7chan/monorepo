/**
 * チャットから選択中セッションの作業フォルダを開くための root を決める。
 * 表示方法は layout ごとに変え、desktop は右パネル、singleColumn は全画面シートを使う。
 */

export type SessionFilesAvailability = {
  /** チャット画面のときだけ出す。設定ページでは 設定 → ファイル と二重になるため出さない */
  chatView: boolean;
  /** 選択中セッションの作業フォルダ。未作成チャット (sessionId が空) では "" */
  cwd: string;
};

/**
 * 作業フォルダを出す root。"" は「出さない」を意味する。
 * ワークスペース root (".") へはフォールバックしない (設定 → ファイル との混同を避ける)。
 */
export function sessionFilesRoot({ chatView, cwd }: SessionFilesAvailability): string {
  return chatView ? cwd : "";
}

/**
 * 作業環境パネルのツリーで隠す名前。`.git` は上限まで溢れる割に作業中に読み書きせず、ネストした
 * repo でも同じノイズになるため名前一致で隠す (設定 → ファイル は隠さない。docs/file-tree.md#隠す行)。
 */
export const SESSION_FILES_HIDDEN_NAMES: readonly string[] = [".git"];

/**
 * ルート直下の `index.html` から作業フォルダ自身を共有できるか。過去のプロジェクト会話は他の会話の
 * ファイルまで公開範囲に入るため、`projectSession` が明示的な false のときだけ許可する (未ロードは出さない側)。
 */
export function canShareSessionRoot(input: { sessionId?: string; projectSession?: boolean }): boolean {
  return (input.sessionId ?? "") !== "" && input.projectSession === false;
}
