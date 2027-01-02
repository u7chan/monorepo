/** GitHub の API が返す、ファイル 1 つ分の差分。行番号の数え方を、読み取りと投稿でそろえる。 */

export interface PatchLine {
  text: string;
  /** 何番目の `@@` に属するか */
  hunk: number;
  /** 変更前の行番号。追加した行では null */
  old: number | null;
  /** 変更後の行番号。削除した行では null */
  new: number | null;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** 差分の行は LF だけで区切る。見出しと注記の行は、どちらの番号も持たない */
export function patchLines(patch: string): PatchLine[] {
  let hunk = 0;
  let [before, after] = [0, 0];
  return patch.split("\n").map((text): PatchLine => {
    const header = HUNK.exec(text);
    if (header) {
      hunk += 1;
      [before, after] = [Number(header[1]), Number(header[2])];
      return { text, hunk, old: null, new: null };
    }
    const kind = text[0];
    if (hunk === 0 || (kind !== "+" && kind !== "-" && kind !== " ")) return { text, hunk, old: null, new: null };
    return { text, hunk, old: kind === "+" ? null : before++, new: kind === "-" ? null : after++ };
  });
}
