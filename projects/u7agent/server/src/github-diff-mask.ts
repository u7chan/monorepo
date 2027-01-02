/**
 * 差分と、改行の違う文章の伏せ字。登録値との完全一致だけを見る `SecretMasker` では、複数行の値が
 * 行頭の記号や CRLF で分断され、そのまま通り抜ける。
 */
import { MIN_SECRET_LENGTH, REDACTED, type SecretMasker } from "./redact";

export const toLf = (text: string) => text.replaceAll(/\r\n?/g, "\n");

/** 改行を LF に揃え、CRLF で登録した値も伏せる */
export function maskText(text: string, masker: SecretMasker): string {
  let result = masker.mask(toLf(text));
  for (const secret of masker.secrets) {
    if (secret.includes("\r")) result = result.replaceAll(toLf(secret), REDACTED);
  }
  return result;
}

/** 複数行の登録値。前後の改行は、ファイルに書いたときに変わり得るので見ない */
function multilineSecrets(masker: SecretMasker): string[] {
  return masker.secrets
    .filter((secret) => /[\r\n]/.test(secret))
    .map((secret) => toLf(secret).replaceAll(/^\n+|\n+$/g, ""))
    .filter((secret) => secret !== "");
}

/** 差分の 1 行の中身を改行で分けたもの。`owner` は元の差分の行 */
type ContentLine = { text: string; owner: number };

/** 変更前と変更後のそれぞれに戻して照合し、値に掛かる行を伏せる */
export function maskDiff(source: string, masker: SecretMasker): string {
  // GitHub の差分は末尾に改行が無い。CRLF のファイルの最終行に残る CR を改行に変えると、行が 1 つ増える
  const diff = source.replaceAll(/\r(?=\n|$)/g, "");
  const secrets = multilineSecrets(masker);
  if (secrets.length === 0) return maskText(diff, masker);
  // 差分の行は LF だけで区切る。単独の CR は行の中身で、その後ろに差分の記号は付かない
  const lines = diff.split("\n");
  const hidden = new Set<number>();
  // 値の途中で差分が切れると全体では一致しないため、値の 1 行分だけでも伏せる
  const fragments = new Set(
    secrets
      .flatMap((secret) => secret.split("\n").map((line) => line.trim()))
      .filter((line) => line.length >= MIN_SECRET_LENGTH),
  );

  const scan = (side: readonly ContentLine[]) => {
    const text = side.map((line) => line.text).join("\n");
    for (const secret of secrets) {
      for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
        const first = text.slice(0, at).split("\n").length - 1;
        const count = secret.split("\n").length;
        for (const { owner } of side.slice(first, first + count)) hidden.add(owner);
      }
    }
  };
  let before: ContentLine[] = [];
  let after: ContentLine[] = [];
  const flush = () => {
    scan(before);
    scan(after);
    [before, after] = [[], []];
  };
  for (const [owner, line] of lines.entries()) {
    if (line.startsWith("@@")) {
      flush();
      continue;
    }
    if (line.startsWith("\\")) continue;
    const content = line
      .slice(1)
      .split("\r")
      .map((text) => ({ text, owner }));
    if (!line.startsWith("+")) before.push(...content);
    if (!line.startsWith("-")) after.push(...content);
    if (content.some(({ text }) => fragments.has(text.trim()))) hidden.add(owner);
  }
  flush();
  return maskText(
    lines.map((line, index) => (hidden.has(index) ? `${line.slice(0, 1)}${REDACTED}` : line)).join("\n"),
    masker,
  );
}
