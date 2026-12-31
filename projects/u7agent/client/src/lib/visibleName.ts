/** 制御文字・方向制御・ゼロ幅・通常の空白以外の空白。見た目に出ないか、並びや幅を変える */
const INVISIBLE = /[\p{C}\p{Default_Ignorable_Code_Point}]|(?! )\p{Z}/gu;

const markOf = (char: string): string =>
  `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/**
 * 承認の判断に使う名前とパスの表示。別の名前と同じに見える文字を、見える印へ置き換える。
 * 通常の空白は語の間の 1 つだけを残す（端と連続は HTML で消えるため）。
 */
export function visibleName(name: string): string {
  return name.replace(/^ +| +$| {2,}/g, (spaces) => "␣".repeat(spaces.length)).replace(INVISIBLE, markOf);
}

/** 承認の判断に使う 1 行の本文の表示。空白とタブは幅で見えるので残し、見えない文字だけを印へ置き換える */
export function visibleLine(line: string): string {
  return line.replace(INVISIBLE, (char) => (char === "\t" || char === "\u3000" ? char : markOf(char)));
}

/** 改行を保ったまま、見えない文字を印へ置き換える */
export function visibleText(text: string): string {
  return text.split("\n").map(visibleLine).join("\n");
}
