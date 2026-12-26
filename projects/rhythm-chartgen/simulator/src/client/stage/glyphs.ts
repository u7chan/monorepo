/** 5×7 のドット文字。1 文字が 1 行（5 ビット）を 32 進で表す。 */
const ROWS: Record<string, string> = {
  A: "EHHVHHH",
  B: "UHHUHHU",
  C: "EHGGGHE",
  D: "UHHHHHU",
  E: "VGGUGGV",
  F: "VGGUGGG",
  G: "EHGNHHF",
  H: "HHHVHHH",
  I: "E44444E",
  J: "72222IC",
  K: "HIKOKIH",
  L: "GGGGGGV",
  M: "HRLLHHH",
  N: "HPLJHHH",
  O: "EHHHHHE",
  P: "UHHUGGG",
  Q: "EHHHLID",
  R: "UHHUKIH",
  S: "FGGE11U",
  T: "V444444",
  U: "HHHHHHE",
  V: "HHHHHA4",
  W: "HHHLLRH",
  X: "HHA4AHH",
  Y: "HHA4444",
  Z: "V1248GV",
  0: "EHHHHHE",
  1: "4C4444E",
  2: "EH168GV",
  3: "EH161HE",
  4: "26AIV22",
  5: "VGU11HE",
  6: "68GUHHE",
  7: "V124888",
  8: "EHHEHHE",
  9: "EHHF12C",
}

export type Glyph = { upper: number; lower: number }

// float の属性で正確に渡せる整数は 24 ビットまでなので、35 ビットを 4 行と 3 行に分ける
const glyphs = new Map<string, Glyph>(
  Object.entries(ROWS).map(([character, rows]) => [
    character,
    {
      upper: Number.parseInt(rows.slice(0, 4), 32),
      lower: Number.parseInt(rows.slice(4), 32),
    },
  ]),
)

export function glyphOf(character: string) {
  return glyphs.get(character)
}
