/**
 * コンテンツ生成 3 ツール共通の有効 / 無効文言と判定 (docs/image-generation.md)。
 * 設定 API の `disabledMessage` も同じ文言を返し、画面とモデルの表示を揃える。
 */
export const CONTENT_DISABLED_MESSAGE =
  "コンテンツ生成は無効化されています。有効にするには 設定 → コンテンツ生成 を開いてください。";

/**
 * 課金前チェックで止めるか (設定トグルが OFF のときだけ true)。
 * キー行なし (未設定・削除後) は false にし、キー再登録を促せるよう `readSettings()` のキー無効エラーへ落とす。
 */
export function contentGenerationDisabled(config: { disabled: boolean } | undefined): boolean {
  return config?.disabled === true;
}
