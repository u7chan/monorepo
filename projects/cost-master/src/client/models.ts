import {
  sideOfBillable,
  type CostKind,
  type CostMasterPayload,
  type CostModelPrice,
  type CostSide,
  type CostUnit,
  type JudgmentChange,
  type MissingJudgment,
} from "../shared/contract";
import { formatCost, formatFetchedAt } from "../shared/format";

export type ModelGroup = {
  modelId: string;
  kind: CostKind;
  enabled: boolean;
  note: string | null;
  prices: CostModelPrice[];
};

/** 表示の単位をモデルに揃える。応答は請求単位ごとの行なので、同じモデルの行をまとめる */
export function groupByModel(models: readonly CostModelPrice[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();

  for (const model of models) {
    const group = groups.get(model.modelId);

    if (group) {
      group.prices.push(model);
      continue;
    }

    groups.set(model.modelId, {
      modelId: model.modelId,
      kind: model.kind,
      enabled: model.enabled,
      note: model.note,
      prices: [model],
    });
  }

  for (const group of groups.values()) {
    group.prices.sort(comparePrices);
  }

  return [...groups.values()];
}

export function countByKind(groups: readonly ModelGroup[]): Record<CostKind, number> {
  const counts: Record<CostKind, number> = { image: 0, speech: 0 };

  for (const group of groups) {
    counts[group.kind] += 1;
  }

  return counts;
}

export type ListFilter = { kind: CostKind; query: string; onlyHidden: boolean };

export function filterGroups(groups: readonly ModelGroup[], filter: ListFilter): ModelGroup[] {
  const query = filter.query.trim().toLowerCase();

  return groups.filter(
    (group) =>
      group.kind === filter.kind &&
      (!filter.onlyHidden || !group.enabled) &&
      group.modelId.toLowerCase().includes(query),
  );
}

/** 表示用の行キー。同じ unit / variant でも入力と出力は別の行なので side を含める */
export function priceKey(price: CostModelPrice): string {
  return `${sideOfBillable(price.billable)}:${price.unit}:${price.variant}`;
}

export function sideOf(price: CostModelPrice): CostSide {
  return sideOfBillable(price.billable);
}

/** 単価は unit → variant（解像度の小さい順）→ billable で読む。文字列順だと 1.5k が 1k より前に来る */
function comparePrices(a: CostModelPrice, b: CostModelPrice): number {
  if (a.unit !== b.unit) {
    return a.unit < b.unit ? -1 : 1;
  }

  const variant = compareVariant(a.variant, b.variant);

  if (variant !== 0) {
    return variant;
  }

  return a.billable < b.billable ? -1 : a.billable > b.billable ? 1 : 0;
}

function compareVariant(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  // 基本単価（variant なし）を先頭にする
  if (a === "") {
    return -1;
  }

  if (b === "") {
    return 1;
  }

  const left = variantOrder(a);
  const right = variantOrder(b);

  if (left.numeric !== right.numeric) {
    return left.numeric ? -1 : 1;
  }

  if (left.value !== right.value) {
    return left.value - right.value;
  }

  return a < b ? -1 : 1;
}

function variantOrder(variant: string): { numeric: boolean; value: number } {
  const match = /^(\d+(?:\.\d+)?)(k?)/i.exec(variant);

  if (match?.[1] === undefined) {
    return { numeric: false, value: 0 };
  }

  // 768 と 1k が混在するので、k を画素数へ揃えてから比べる
  return { numeric: true, value: Number(match[1]) * (match[2] === "" ? 1 : 1000) };
}

/** `high_1.5k` を品質と解像度に分ける。`high_resolution` のように数字で終わらないものは分けない */
function splitVariant(variant: string): { quality: string; size: string } {
  const match = /^(.+)_(\d+(?:\.\d+)?k?)$/i.exec(variant);

  return match?.[1] === undefined || match[2] === undefined
    ? { quality: "", size: variant }
    : { quality: match[1], size: match[2] };
}

/** 見出しの並び。1 枚の額に近い単位を先に置く */
const SECTION_UNITS = [
  "image",
  "megapixel",
  "character",
  "byte",
  "token",
  "minute",
  "request",
] as const satisfies readonly CostUnit[];

export type PriceLine = { quality: string; prices: { size: string; price: CostModelPrice }[] };

export type PriceSummary = {
  unit: CostUnit;
  /** 並べ替えと行の右端に使う 1 件 */
  lowest: CostModelPrice;
  highestUsd: number;
  /** `lowest` が出力側のときの入力単価。同じ単位を優先するが、`unit` と違うこともある */
  input: CostModelPrice | null;
  /** 内訳に出す価格の数。`input` は行に出すので含めない */
  count: number;
  lines: PriceLine[];
};

export function summarizePrices(group: ModelGroup): PriceSummary | null {
  const outputs = group.prices.filter((price) => sideOf(price) === "output");
  const basis = outputs.length > 0 ? outputs : group.prices;
  const unit = SECTION_UNITS.find((candidate) => basis.some((price) => price.unit === candidate));

  if (unit === undefined) {
    return null;
  }

  const candidates = basis.filter((price) => price.unit === unit);
  // 加算オプション（style_references など）は単独では買えないので、基本か解像度の行があるうちは最安に選ばない
  const standalone = candidates.filter(
    ({ variant }) => variant === "" || variantOrder(splitVariant(variant).size).numeric,
  );
  const lowest = (standalone.length > 0 ? standalone : candidates).reduce((a, b) => (b.costUsd < a.costUsd ? b : a));
  const inputs = outputs.length > 0 ? group.prices.filter((price) => sideOf(price) === "input") : [];
  const input = inputs.find((price) => price.unit === unit) ?? inputs[0] ?? null;
  const details = group.prices.filter((price) => price !== input);

  return {
    unit,
    lowest,
    highestUsd: Math.max(...candidates.map((price) => price.costUsd)),
    input,
    count: details.length,
    lines: priceLines(details),
  };
}

const QUALITY_ORDER = ["", "low", "medium", "high"];

function priceLines(prices: readonly CostModelPrice[]): PriceLine[] {
  const lines = new Map<string, PriceLine>();

  for (const price of prices) {
    const { quality, size } = splitVariant(price.variant);
    const line = lines.get(quality) ?? { quality, prices: [] };

    line.prices.push({ size, price });
    lines.set(quality, line);
  }

  for (const line of lines.values()) {
    line.prices.sort((a, b) => unitRank(a.price.unit) - unitRank(b.price.unit) || compareVariant(a.size, b.size));
  }

  return [...lines.values()].sort(
    (a, b) => qualityRank(a.quality) - qualityRank(b.quality) || compareText(a.quality, b.quality),
  );
}

function unitRank(unit: CostUnit): number {
  return SECTION_UNITS.indexOf(unit);
}

function qualityRank(quality: string): number {
  const index = QUALITY_ORDER.indexOf(quality);

  return index === -1 ? QUALITY_ORDER.length : index;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type ModelSort = "cost" | "name";
export type ModelEntry = { group: ModelGroup; summary: PriceSummary };
/** `unit` が null の節は、単位をまたいで並べたもの */
export type ModelSection = { unit: CostUnit | null; entries: ModelEntry[] };

/** 単位の違う単価は比べられないので、安い順は単位ごとの節に分ける */
export function buildSections(groups: readonly ModelGroup[], sort: ModelSort): ModelSection[] {
  const entries = groups.flatMap((group) => {
    const summary = summarizePrices(group);

    return summary === null ? [] : [{ group, summary }];
  });

  if (entries.length === 0) {
    return [];
  }

  if (sort === "name") {
    return [{ unit: null, entries: entries.sort(compareByName) }];
  }

  return SECTION_UNITS.map((unit) => ({
    unit,
    entries: entries.filter((entry) => entry.summary.unit === unit).sort(compareByCost),
  })).filter((section) => section.entries.length > 0);
}

function compareByName(a: ModelEntry, b: ModelEntry): number {
  return compareText(a.group.modelId, b.group.modelId);
}

function compareByCost(a: ModelEntry, b: ModelEntry): number {
  const left = a.summary;
  const right = b.summary;

  // 入力単価しか無いモデルは出力単価と比べられないので、後ろにまとめる
  if (sideOf(left.lowest) !== sideOf(right.lowest)) {
    return sideOf(left.lowest) === "output" ? -1 : 1;
  }

  return left.lowest.costUsd - right.lowest.costUsd || left.highestUsd - right.highestUsd || compareByName(a, b);
}

/** 画面で確定した判断を 1 モデル分だけ反映する。同じモデルに価格行が複数あるので全行を揃える */
export function withJudgment(payload: CostMasterPayload, modelId: string, change: JudgmentChange): CostMasterPayload {
  return {
    ...payload,
    models: payload.models.map((model) =>
      model.modelId === modelId
        ? {
            ...model,
            enabled: change.enabled ?? model.enabled,
            note: change.note === undefined ? model.note : change.note || null,
          }
        : model,
    ),
  };
}

export function filterMissingJudgments(missing: readonly MissingJudgment[], query: string): MissingJudgment[] {
  const needle = query.trim().toLowerCase();

  return missing.filter((row) => !row.enabled && row.modelId.toLowerCase().includes(needle));
}

export function withMissingJudgment(
  missing: readonly MissingJudgment[],
  modelId: string,
  change: JudgmentChange,
): MissingJudgment[] {
  return missing.map((row) =>
    row.modelId === modelId
      ? {
          ...row,
          enabled: change.enabled ?? row.enabled,
          note: change.note === undefined ? row.note : change.note || null,
        }
      : row,
  );
}

export const KIND_LABEL: Record<CostKind, string> = { image: "画像", speech: "音声" };

/** 人が読むための書き出し。取り込みには使わない */
export function judgmentsMarkdown(
  payload: CostMasterPayload,
  missingJudgments: readonly MissingJudgment[] = [],
): string {
  const entries = buildSections(groupByModel(payload.models), "name").flatMap((section) => section.entries);
  const hidden = entries.filter(({ group }) => !group.enabled);
  const noted = entries.filter(({ group }) => group.enabled && group.note !== null);
  const missing = missingJudgments.filter((row) => !row.enabled || row.note !== null);

  return [
    "# コストマスタの判断",
    `価格の取得: ${formatFetchedAt(payload.fetchedAt)}（v${payload.version}）`,
    ...markdownSection("出さないモデル", hidden),
    ...(noted.length === 0 ? [] : markdownSection("メモのある「出す」モデル", noted)),
    ...(missing.length === 0 ? [] : missingMarkdownSection(missing)),
  ]
    .join("\n\n")
    .concat("\n");
}

function missingMarkdownSection(missing: readonly MissingJudgment[]): string[] {
  const rows = missing.map(
    (row) => `| ${[row.modelId, row.enabled ? "出す" : "出さない", row.note ?? ""].map(markdownCell).join(" | ")} |`,
  );

  return [
    `## 価格マスタに無いモデル（${missing.length} 件）`,
    ["| モデル | 判断 | メモ |", "| --- | --- | --- |", ...rows].join("\n"),
  ];
}

function markdownSection(title: string, entries: readonly ModelEntry[]): string[] {
  const rows = entries.map(({ group, summary: { lowest } }) => {
    const price = formatCost(lowest.costUsd, lowest.unit);

    return `| ${[group.modelId, KIND_LABEL[group.kind], price, group.note ?? ""].map(markdownCell).join(" | ")} |`;
  });

  return [
    `## ${title}（${entries.length} 件）`,
    rows.length === 0
      ? "なし"
      : ["| モデル | 種類 | 最安単価 | メモ |", "| --- | --- | --- | --- |", ...rows].join("\n"),
  ];
}

/** 表と文字装飾を崩す記号を無効にする。メモは自由入力なので、改行も 1 行に畳む */
function markdownCell(text: string): string {
  return text.replace(/[\\|`*_[\]<>~]/g, "\\$&").replace(/\s*[\r\n]+\s*/g, " ");
}

/** 一覧で名前を拾いやすくするため、`modelId` を提供元と名前に分ける。`/` が無い id は名前だけにする */
export function splitModelId(modelId: string): { provider: string; name: string } {
  const slash = modelId.indexOf("/");

  if (slash <= 0 || slash === modelId.length - 1) {
    return { provider: "", name: modelId };
  }

  return { provider: modelId.slice(0, slash), name: modelId.slice(slash + 1) };
}
