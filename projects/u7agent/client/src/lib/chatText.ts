/** 空白だけの本文は画面に何も出ないため、ライブと履歴の表示判定で同じ境界を使う */
export function hasVisibleText(text: string): boolean {
  return text.trim() !== "";
}
