import { describe, expect, test } from "bun:test";
import {
  buildSections,
  countByKind,
  filterGroups,
  filterMissingJudgments,
  groupByModel,
  judgmentsMarkdown,
  priceKey,
  sideOf,
  splitModelId,
  summarizePrices,
  withJudgment,
  withMissingJudgment,
  type ModelSection,
} from "../src/client/models";
import type { CostModelPrice } from "../src/shared/contract";

function price(overrides: Partial<CostModelPrice> = {}): CostModelPrice {
  return {
    provider: "openrouter",
    modelId: "vendor/a",
    kind: "image",
    billable: "output_image",
    unit: "image",
    variant: "",
    costUsd: 0.06,
    currency: "USD",
    enabled: true,
    note: null,
    ...overrides,
  };
}

describe("priceKey", () => {
  test("入力と出力は別の行として区別する", () => {
    const input = price({ modelId: "tts/a", billable: "input_text", unit: "token" });
    const output = price({ modelId: "tts/a", billable: "output_audio", unit: "token" });

    expect(sideOf(input)).toBe("input");
    expect(sideOf(output)).toBe("output");
    expect(priceKey(input)).not.toBe(priceKey(output));
  });
});

describe("groupByModel", () => {
  test("同じモデルの行をまとめ、初出の順を保つ", () => {
    const groups = groupByModel([
      price({ modelId: "b" }),
      price({ modelId: "a", unit: "image" }),
      price({ modelId: "a", unit: "token", costUsd: 0.00003 }),
    ]);

    expect(groups.map((group) => group.modelId)).toEqual(["b", "a"]);
    expect(groups[1]?.prices.map((entry) => entry.unit)).toEqual(["image", "token"]);
  });

  test("単価は基本単価を先頭に、解像度の小さい順へ並べる", () => {
    const groups = groupByModel([
      price({ variant: "2k" }),
      price({ variant: "1.5k" }),
      price({ variant: "1k" }),
      price({ variant: "768" }),
      price({ variant: "" }),
      price({ unit: "token", costUsd: 0.00003 }),
    ]);

    expect(groups[0]?.prices.map((entry) => entry.variant)).toEqual(["", "768", "1k", "1.5k", "2k", ""]);
  });

  test("enabled と note はモデルの判断として 1 つだけ持つ", () => {
    const groups = groupByModel([price({ enabled: false, note: "高価" })]);

    expect(groups[0]).toMatchObject({ enabled: false, note: "高価" });
  });
});

function summaryOf(...prices: CostModelPrice[]) {
  const group = groupByModel(prices)[0];
  const summary = group === undefined ? null : summarizePrices(group);

  if (summary === null) {
    throw new Error("要約できる価格がありません");
  }

  return summary;
}

describe("summarizePrices", () => {
  test("品質つきの解像度でも、先頭の行ではなく最安の行を代表にする", () => {
    const summary = summaryOf(
      price({ variant: "high_1.5k", costUsd: 0.0315 }),
      price({ variant: "high_4k", costUsd: 0.21 }),
      price({ variant: "low_1k", costUsd: 0.01125 }),
    );

    expect(summary.lowest.variant).toBe("low_1k");
    expect(summary.highestUsd).toBe(0.21);
  });

  test("基本単価があるときは、それより安い加算オプションを最安にしない", () => {
    const summary = summaryOf(
      price({ variant: "", costUsd: 0.06 }),
      price({ variant: "style_references", costUsd: 0.005 }),
    );

    expect(summary.lowest.costUsd).toBe(0.06);
  });

  test("加算オプションの形の行しか無ければ、その中の最安を使う", () => {
    const summary = summaryOf(
      price({ variant: "moodboards", costUsd: 0.07 }),
      price({ variant: "style_references", costUsd: 0.065 }),
    );

    expect(summary.lowest.costUsd).toBe(0.065);
  });

  test("別の単位の行は最安に混ぜず、内訳にだけ残す", () => {
    const summary = summaryOf(
      price({ variant: "", costUsd: 0.03 }),
      price({ unit: "request", variant: "surcharge", costUsd: 0.02 }),
    );

    expect(summary.unit).toBe("image");
    expect(summary.lowest.costUsd).toBe(0.03);
    expect(summary.lines.flatMap((line) => line.prices.map((entry) => entry.price.unit))).toEqual(["image", "request"]);
  });

  test("入力と出力があるときは出力を代表にし、入力は別に持って種類に数えない", () => {
    const summary = summaryOf(
      price({ kind: "speech", billable: "input_text", unit: "token", costUsd: 0.0000005 }),
      price({ kind: "speech", billable: "output_audio", unit: "token", costUsd: 0.00001 }),
    );

    expect(summary.lowest.billable).toBe("output_audio");
    expect(summary.input?.costUsd).toBe(0.0000005);
    expect(summary.count).toBe(1);
  });

  test("入力と出力で単位が違っても出力を代表にし、入力は元の単位のまま持つ", () => {
    const summary = summaryOf(
      price({ kind: "speech", billable: "input_text", unit: "token", costUsd: 0.0000005 }),
      price({ kind: "speech", billable: "output_audio", unit: "minute", costUsd: 0.15 }),
    );

    expect(summary.unit).toBe("minute");
    expect(summary.lowest.billable).toBe("output_audio");
    expect(summary.input?.unit).toBe("token");
    expect(summary.count).toBe(1);
  });

  test("内訳は品質ごとに分け、低い品質・小さい解像度から並べる", () => {
    const summary = summaryOf(
      price({ variant: "high_1k", costUsd: 0.0225 }),
      price({ variant: "low_2k", costUsd: 0.03 }),
      price({ variant: "low_1.5k", costUsd: 0.018 }),
      price({ variant: "low_1k", costUsd: 0.01125 }),
    );

    expect(summary.lines.map((line) => [line.quality, line.prices.map((entry) => entry.size)])).toEqual([
      ["low", ["1k", "1.5k", "2k"]],
      ["high", ["1k"]],
    ]);
  });

  test("数字で終わらない variant は品質と解像度に分けない", () => {
    const summary = summaryOf(price({ variant: "" }), price({ variant: "high_resolution", costUsd: 0.09 }));

    expect(summary.lines.map((line) => line.prices.map((entry) => entry.size))).toEqual([["", "high_resolution"]]);
  });
});

function idsOf(sections: readonly ModelSection[]) {
  return sections.map((section) => [section.unit, section.entries.map((entry) => entry.group.modelId)]);
}

describe("buildSections", () => {
  test("安い順は単位ごとに節を分け、その中で最安の単価を比べる", () => {
    const groups = groupByModel([
      price({ modelId: "request", unit: "request", costUsd: 0.02 }),
      price({ modelId: "token", unit: "token", costUsd: 0.000001 }),
      price({ modelId: "expensive", costUsd: 0.05 }),
      price({ modelId: "cheapest-at-low", variant: "high_1k", costUsd: 0.2 }),
      price({ modelId: "cheapest-at-low", variant: "low_1k", costUsd: 0.01 }),
      price({ modelId: "megapixel", unit: "megapixel", costUsd: 0.001 }),
    ]);

    expect(idsOf(buildSections(groups, "cost"))).toEqual([
      ["image", ["cheapest-at-low", "expensive"]],
      ["megapixel", ["megapixel"]],
      ["token", ["token"]],
      ["request", ["request"]],
    ]);
  });

  test("最安が同じなら上限の安い順、それも同じなら名前順にする", () => {
    const groups = groupByModel([
      price({ modelId: "wide", variant: "1k", costUsd: 0.03 }),
      price({ modelId: "wide", variant: "2k", costUsd: 0.06 }),
      price({ modelId: "b", costUsd: 0.03 }),
      price({ modelId: "a", costUsd: 0.03 }),
    ]);

    expect(idsOf(buildSections(groups, "cost"))).toEqual([["image", ["a", "b", "wide"]]]);
  });

  test("入力単価しか無いモデルは、出力単価で並ぶモデルの後ろに置く", () => {
    const groups = groupByModel([
      price({ modelId: "input-only", kind: "speech", billable: "input_text", unit: "token", costUsd: 0.0000001 }),
      price({ modelId: "with-output", kind: "speech", billable: "input_text", unit: "token", costUsd: 0.0000005 }),
      price({ modelId: "with-output", kind: "speech", billable: "output_audio", unit: "token", costUsd: 0.00001 }),
    ]);

    expect(idsOf(buildSections(groups, "cost"))).toEqual([["token", ["with-output", "input-only"]]]);
  });

  test("名前順は単位をまたいで 1 つの節にまとめる", () => {
    const groups = groupByModel([
      price({ modelId: "b" }),
      price({ modelId: "c", unit: "token" }),
      price({ modelId: "a", unit: "megapixel" }),
    ]);

    expect(idsOf(buildSections(groups, "name"))).toEqual([[null, ["a", "b", "c"]]]);
  });

  test("モデルが無ければ節を作らない", () => {
    expect(buildSections([], "cost")).toEqual([]);
    expect(buildSections([], "name")).toEqual([]);
  });
});

describe("filterGroups", () => {
  const groups = groupByModel([
    price({ modelId: "google/gemini-image" }),
    price({ modelId: "openai/gpt-image", enabled: false }),
    price({ modelId: "google/gemini-tts", kind: "speech", billable: "input_text", unit: "token" }),
  ]);
  const ids = (filter: Partial<Parameters<typeof filterGroups>[1]>) =>
    filterGroups(groups, { kind: "image", query: "", onlyHidden: false, ...filter }).map((group) => group.modelId);

  test("選んだ種類だけを返す", () => {
    expect(ids({})).toEqual(["google/gemini-image", "openai/gpt-image"]);
    expect(ids({ kind: "speech" })).toEqual(["google/gemini-tts"]);
  });

  test("モデル名と提供元の一部で絞り、大文字小文字と前後の空白は区別しない", () => {
    expect(ids({ query: " GOOGLE " })).toEqual(["google/gemini-image"]);
    expect(ids({ query: "gpt" })).toEqual(["openai/gpt-image"]);
  });

  test("一覧に出さないモデルだけに絞る", () => {
    expect(ids({ onlyHidden: true })).toEqual(["openai/gpt-image"]);
  });
});

describe("countByKind", () => {
  test("行ではなくモデルを数える", () => {
    const groups = groupByModel([
      price({ modelId: "img/a" }),
      price({ modelId: "tts/a", kind: "speech", billable: "input_text", unit: "token" }),
      price({ modelId: "tts/a", kind: "speech", billable: "output_audio", unit: "token" }),
    ]);

    expect(countByKind(groups)).toEqual({ image: 1, speech: 1 });
  });
});

describe("withJudgment", () => {
  const payload = {
    version: 3,
    fetchedAt: 1_794_600_000_000,
    models: [
      price({ modelId: "a", unit: "image", enabled: true }),
      price({ modelId: "a", unit: "token", enabled: true }),
      price({ modelId: "b", enabled: true }),
    ],
  };

  test("同じモデルの行すべてに反映し、他のモデルと世代は変えない", () => {
    const next = withJudgment(payload, "a", { enabled: false });

    expect(next.models.filter((model) => model.modelId === "a").every((model) => !model.enabled)).toBe(true);
    expect(next.models.find((model) => model.modelId === "b")?.enabled).toBe(true);
    expect(next.version).toBe(payload.version);
    expect(next.fetchedAt).toBe(payload.fetchedAt);
  });

  test("元の payload を書き換えない", () => {
    withJudgment(payload, "a", { enabled: false });

    expect(payload.models.every((model) => model.enabled)).toBe(true);
  });
});

describe("withJudgment（メモ）", () => {
  test("送った項目だけを変え、空のメモは null にする", () => {
    const payload = { version: 1, fetchedAt: 1, models: [price({ enabled: false, note: "高価" })] };

    expect(withJudgment(payload, "vendor/a", { note: "様子見" }).models[0]).toMatchObject({
      enabled: false,
      note: "様子見",
    });
    expect(withJudgment(payload, "vendor/a", { note: "" }).models[0]?.note).toBeNull();
    expect(withJudgment(payload, "vendor/a", { enabled: true }).models[0]).toMatchObject({
      enabled: true,
      note: "高価",
    });
  });
});

describe("judgmentsMarkdown", () => {
  const fetchedAt = Date.UTC(2026, 11, 24, 15, 0);

  test("出さないモデルと、メモのある「出す」モデルを分けて 1 モデル 1 行で書く", () => {
    const markdown = judgmentsMarkdown({
      version: 6,
      fetchedAt,
      models: [
        price({ modelId: "vendor/b", enabled: false, note: "高価", costUsd: 0.06 }),
        price({ modelId: "vendor/b", enabled: false, note: "高価", variant: "4k", costUsd: 0.2 }),
        price({ modelId: "vendor/a", enabled: false }),
        price({ modelId: "vendor/c", kind: "speech", billable: "input_text", unit: "character", note: "様子見" }),
        price({ modelId: "vendor/d" }),
      ],
    });

    expect(markdown).toBe(`# コストマスタの判断

価格の取得: 2026-12-25 00:00（v6）

## 出さないモデル（2 件）

| モデル | 種類 | 最安単価 | メモ |
| --- | --- | --- | --- |
| vendor/a | 画像 | $0.06/枚 |  |
| vendor/b | 画像 | $0.06/枚 | 高価 |

## メモのある「出す」モデル（1 件）

| モデル | 種類 | 最安単価 | メモ |
| --- | --- | --- | --- |
| vendor/c | 音声 | $60000/1M 文字 | 様子見 |
`);
  });

  test("判断もメモも無ければ「なし」とだけ書く", () => {
    const markdown = judgmentsMarkdown({ version: 6, fetchedAt, models: [price()] });

    expect(markdown).toContain("## 出さないモデル（0 件）\n\nなし");
    expect(markdown).not.toContain("メモのある");
  });

  test("メモの改行と記号で表を崩さない", () => {
    const markdown = judgmentsMarkdown({
      version: 6,
      fetchedAt,
      models: [price({ enabled: false, note: "a|b\n<img> \\" })],
    });

    expect(markdown).toContain("| a\\|b \\<img\\> \\\\ |");
  });

  test("価格マスタに無いモデルの判断とメモを別節に出す", () => {
    const markdown = judgmentsMarkdown({ version: 6, fetchedAt, models: [price()] }, [
      { modelId: "vendor/gone", enabled: false, note: "削除済み" },
      { modelId: "vendor/enabled-only", enabled: true, note: null },
    ]);

    expect(markdown).toContain(
      "## 価格マスタに無いモデル（1 件）\n\n| モデル | 判断 | メモ |\n| --- | --- | --- |\n| vendor/gone | 出さない | 削除済み |",
    );
    expect(markdown).not.toContain("vendor/enabled-only");
  });
});

describe("filterMissingJudgments / withMissingJudgment", () => {
  const missing = [
    { modelId: "fish-audio/s1", enabled: false, note: "旧版" },
    { modelId: "google/gemini-3-pro", enabled: true, note: null },
  ];

  test("非表示だけを検索条件で絞る", () => {
    expect(filterMissingJudgments(missing, "").map((row) => row.modelId)).toEqual(["fish-audio/s1"]);
    expect(filterMissingJudgments(missing, " FISH ").map((row) => row.modelId)).toEqual(["fish-audio/s1"]);
    expect(filterMissingJudgments(missing, "openai")).toEqual([]);
  });

  test("送った項目だけを更新し、空のメモは null にする", () => {
    expect(withMissingJudgment(missing, "fish-audio/s1", { note: "" })[0]).toEqual({
      modelId: "fish-audio/s1",
      enabled: false,
      note: null,
    });
    expect(withMissingJudgment(missing, "fish-audio/s1", { enabled: true })[0]).toEqual({
      modelId: "fish-audio/s1",
      enabled: true,
      note: "旧版",
    });
  });
});

describe("splitModelId", () => {
  test("先頭の / で提供元と名前に分ける", () => {
    expect(splitModelId("black-forest-labs/flux-3-image")).toEqual({
      provider: "black-forest-labs",
      name: "flux-3-image",
    });
  });

  test("名前に / を含んでも 2 つ目以降は名前に残す", () => {
    expect(splitModelId("vendor/family/model")).toEqual({ provider: "vendor", name: "family/model" });
  });

  test("/ が無い・端にある id は全体を名前にする", () => {
    expect(splitModelId("standalone")).toEqual({ provider: "", name: "standalone" });
    expect(splitModelId("/leading")).toEqual({ provider: "", name: "/leading" });
    expect(splitModelId("trailing/")).toEqual({ provider: "", name: "trailing/" });
  });
});
