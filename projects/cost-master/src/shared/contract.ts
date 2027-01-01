/** 上流の `unit` 語彙。これ以外の行はマスタに載せない（表示側が単価を整形できないため） */
export const COST_UNITS = ["image", "megapixel", "token", "character", "byte", "minute", "request"] as const;
export type CostUnit = (typeof COST_UNITS)[number];

/**
 * モデルの種類。`unit` と `billable` では判別できない（`token` は画像にも音声にもあり、
 * 音声の多くは入力の行しか持たない）ので、取り込みの系統で確定させて行に持たせる。
 */
export const COST_KINDS = ["image", "speech"] as const;
export type CostKind = (typeof COST_KINDS)[number];

export function isCostKind(value: unknown): value is CostKind {
  return typeof value === "string" && (COST_KINDS as readonly string[]).includes(value);
}

/**
 * 価格行が「何を」請求するか。画像は出力だけ、TTS は入力（文字・バイト・トークン）と
 * 出力（音声トークン・分）の両方を返す。
 */
export const COST_BILLABLES = ["output_image", "input_text", "output_audio"] as const;
export type CostBillable = (typeof COST_BILLABLES)[number];

export function isCostBillable(value: unknown): value is CostBillable {
  return typeof value === "string" && (COST_BILLABLES as readonly string[]).includes(value);
}

/** 表示用の入力 / 出力。`billable` の語彙を DTO へ持ち込まないための正規化 */
export type CostSide = "input" | "output";

export function sideOfBillable(billable: string): CostSide {
  return billable.startsWith("input_") ? "input" : "output";
}

/** 上流が複数 provider を返しても、この版では 1 つに固定する */
export const PROVIDER = "openrouter";

export const SERVICE_NAME = "cost-master";

/** マスタのファイル種別。画面からのダウンロード / アップロードの対象 */
export const MASTER_KINDS = ["prices", "enabled"] as const;
export type MasterKind = (typeof MASTER_KINDS)[number];

export function isMasterKind(value: string): value is MasterKind {
  return (MASTER_KINDS as readonly string[]).includes(value);
}

/**
 * マスタを読めない理由。`/api/health` にだけ出し、切り分けに使う。ファイルの中身は含めない
 * （画面が空になったときに、ログを見なくても原因へ辿り着けるようにする）。
 */
export const MASTER_FAILURES = [
  "prices-missing",
  "enabled-missing",
  "prices-unreadable",
  "prices-no-usable-rows",
  "enabled-unreadable",
] as const;
export type MasterFailure = (typeof MASTER_FAILURES)[number];

export function isMasterFailure(value: unknown): value is MasterFailure {
  return typeof value === "string" && (MASTER_FAILURES as readonly string[]).includes(value);
}

/** `fetchedAt` は epoch ms。u7agent の `catalogSource` / `fetchedAt` と同じ単位に揃える */
export type CostModelPrice = {
  provider: string;
  modelId: string;
  kind: CostKind;
  billable: string;
  unit: CostUnit;
  /** 解像度ティアとは限らない（`style_references` などの加算オプションを含む）。宣言が無ければ "" */
  variant: string;
  costUsd: number;
  currency: "USD";
  /** 人手の判断。既定は true */
  enabled: boolean;
  note: string | null;
};

export type CostMasterPayload = {
  /** 価格行が変わったときだけ進む世代 */
  version: number;
  /** 価格データの取得時刻 (epoch ms) */
  fetchedAt: number;
  models: CostModelPrice[];
};

export type CostMasterHealth = {
  ok: boolean;
  service: typeof SERVICE_NAME;
  /** マスタを読めていないときは null */
  masterFetchedAt: number | null;
  version: number | null;
  /** 読めていないときだけ入る。正常時は付けない（u7agent が読む項目を増やさない） */
  failure?: MasterFailure;
  /** `prices-no-usable-rows` のときの、落とした行数 */
  rowsDropped?: number;
};

export type CostMasterError = { error: "master_unavailable" };

/** 1 モデルの判断のうち変える項目。`note` の "" はメモの削除 */
export type JudgmentChange = {
  enabled?: boolean;
  note?: string;
};

/** 画面から 1 モデルの判断を変える要求。`enabled` と `note` の少なくとも片方を持つ */
export type JudgmentUpdate = JudgmentChange & { modelId: string };

export type JudgmentApplied = { applied: true };

/** `enabled.json` には残っているが、現在の `prices.json` に無いモデルの判断 */
export type MissingJudgment = {
  modelId: string;
  enabled: boolean;
  note: string | null;
};

/** 画面が「新規追加」と「マスタ外」を識別するための補助情報。`/api/models` の契約は変えない */
export type CostMasterChanges = {
  /** 直前の `prices.json.bak` に無く、現在の `prices.json` にある modelId（.bak が無い・読めないときは空） */
  addedModelIds: string[];
  /** `enabled.json` にあるが、現在の `prices.json` に無いモデル（modelId 順） */
  missingJudgments: MissingJudgment[];
};
