export type DiffLine = { kind: "same" | "add" | "delete"; text: string };
export type DiffHunk = { lines: DiffLine[] };

/** 表の大きさの上限。超えたら細かく突き合わせず、変わった範囲を丸ごと差し替えとして出す */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

const linesOf = (text: string) => (text === "" ? [] : text.replaceAll(/\r\n?/g, "\n").split("\n"));

function middleOf(before: string[], after: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ kind: "delete", text });
  const added = (text: string): DiffLine => ({ kind: "add", text });
  if (before.length * after.length > MAX_CELLS) return [...before.map(removed), ...after.map(added)];
  const width = after.length + 1;
  /** `before[i..]` と `after[j..]` の、共通する行の最長の数 */
  const common = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      common[i * width + j] =
        before[i] === after[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const lines: DiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      lines.push({ kind: "same", text: before[i]! });
      i += 1;
      j += 1;
    } else if (j >= after.length || (i < before.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      lines.push(removed(before[i]!));
      i += 1;
    } else {
      lines.push(added(after[j]!));
      j += 1;
    }
  }
  return lines;
}

/** 行ごとの差分を、変更の前後 3 行を付けたまとまりに分ける */
export function lineDiff(beforeText: string, afterText: string): DiffHunk[] {
  const before = linesOf(beforeText);
  const after = linesOf(afterText);
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const same = (text: string): DiffLine => ({ kind: "same", text });
  const lines = [
    ...before.slice(0, head).map(same),
    ...middleOf(before.slice(head, before.length - tail), after.slice(head, after.length - tail)),
    ...before.slice(before.length - tail).map(same),
  ];
  const hunks: DiffHunk[] = [];
  let end = -1;
  for (const [index, { kind }] of lines.entries()) {
    if (kind === "same") continue;
    const from = Math.max(index - CONTEXT, end, 0);
    const to = Math.min(index + CONTEXT + 1, lines.length);
    const current = hunks.at(-1);
    // 前のまとまりと隙間なく続くなら、分けない
    if (current && index - CONTEXT <= end) current.lines.push(...lines.slice(from, to));
    else hunks.push({ lines: lines.slice(from, to) });
    end = to;
  }
  return hunks;
}
