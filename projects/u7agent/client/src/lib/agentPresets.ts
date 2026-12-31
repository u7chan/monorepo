/** `public/` に置くとハッシュが付かず毎回取り直しになる。`.webp` の import は Node のテストで読めない */
function presetIconUrl(id: string): string {
  return new URL(`../assets/agent-icons/${id}.webp`, import.meta.url).href;
}

/** 汎用アシスタント専用の同梱アイコン。自作エージェントの選択候補とは分ける */
export const BUILTIN_AGENT_PRESET = {
  id: "robot",
  label: "汎用アシスタント",
  src: presetIconUrl("robot"),
} as const;

/**
 * 同梱のプリセットアイコン。`icon` には `preset:<id>` を保存し、表示先はこの一覧で解決する。
 * 画像は WebP（16 KiB 以下）を `client/src/assets/agent-icons/` に置く (`docs/api-catalog.md#エージェント定義のアイコン`)。
 */
export const AGENT_PRESETS = [
  { id: "lantern-explorer", label: "ランタン探検家", src: presetIconUrl("lantern-explorer") },
  { id: "cat-ear-agent", label: "猫耳", src: presetIconUrl("cat-ear-agent") },
  { id: "pink-twin-tail", label: "ピンクツインテール", src: presetIconUrl("pink-twin-tail") },
  { id: "goggle-agent", label: "ゴーグル", src: presetIconUrl("goggle-agent") },
  { id: "witch", label: "魔女", src: presetIconUrl("witch") },
  { id: "hooded-robot", label: "フードロボット", src: presetIconUrl("hooded-robot") },
  { id: "flower-agent", label: "フラワー", src: presetIconUrl("flower-agent") },
  { id: "fox-agent", label: "キツネ", src: presetIconUrl("fox-agent") },
  { id: "scarf-robot", label: "マフラーロボット", src: presetIconUrl("scarf-robot") },
  { id: "hamster-coder", label: "ハムスターコーダー", src: presetIconUrl("hamster-coder") },
  { id: "cat-hood-agent", label: "猫フード", src: presetIconUrl("cat-hood-agent") },
  { id: "panda-robot", label: "パンダロボット", src: presetIconUrl("panda-robot") },
  { id: "glasses-agent", label: "メガネ", src: presetIconUrl("glasses-agent") },
  { id: "sheep", label: "ヒツジ", src: presetIconUrl("sheep") },
  { id: "blue-twin-tail", label: "ブルーツインテール", src: presetIconUrl("blue-twin-tail") },
  { id: "hacker-robot", label: "ハッカーロボット", src: presetIconUrl("hacker-robot") },
  { id: "angel", label: "天使", src: presetIconUrl("angel") },
  { id: "demon", label: "悪魔", src: presetIconUrl("demon") },
  { id: "explorer", label: "探検家", src: presetIconUrl("explorer") },
  { id: "sprout-robot", label: "ふたばロボット", src: presetIconUrl("sprout-robot") },
  { id: "office-agent", label: "オフィス", src: presetIconUrl("office-agent") },
  { id: "rabbit", label: "ウサギ", src: presetIconUrl("rabbit") },
  { id: "captain-robot", label: "船長ロボット", src: presetIconUrl("captain-robot") },
  { id: "fox-mask-agent", label: "狐面", src: presetIconUrl("fox-mask-agent") },
  { id: "astronaut", label: "宇宙飛行士", src: presetIconUrl("astronaut") },
  { id: "shark-hood-agent", label: "サメフード", src: presetIconUrl("shark-hood-agent") },
  { id: "maid", label: "メイド", src: presetIconUrl("maid") },
  { id: "chef-robot", label: "シェフロボット", src: presetIconUrl("chef-robot") },
  { id: "engineer", label: "エンジニア", src: presetIconUrl("engineer") },
  { id: "medic", label: "メディック", src: presetIconUrl("medic") },
] as const;

export type AgentPreset = (typeof AGENT_PRESETS)[number] | typeof BUILTIN_AGENT_PRESET;

/**
 * `preset:<id>` から同梱アイコンを引く。未対応の id は undefined を返し、表示側は星へ落とす
 * (サーバーは id の形だけを見るため、古いバックアップの未知 id もここで吸収する)。
 */
export function agentPresetOf(icon: string | undefined): AgentPreset | undefined {
  if (!icon?.startsWith("preset:")) return undefined;
  const id = icon.slice("preset:".length);
  if (id === BUILTIN_AGENT_PRESET.id) return BUILTIN_AGENT_PRESET;
  return AGENT_PRESETS.find((preset) => preset.id === id);
}

/** 保存する `preset:<id>` を作る。選択 UI と表示解決で同じ値を使う */
export function agentPresetValue(preset: AgentPreset): string {
  return `preset:${preset.id}`;
}

/** 新規エージェント作成時の初期値として 30 体のプリセットから 1 つをランダムに選ぶ */
export function randomAgentPresetIcon(random: () => number = Math.random): string {
  const raw = Math.floor(random() * AGENT_PRESETS.length);
  const index = Math.min(AGENT_PRESETS.length - 1, Math.max(0, raw));
  return agentPresetValue(AGENT_PRESETS[index]);
}
