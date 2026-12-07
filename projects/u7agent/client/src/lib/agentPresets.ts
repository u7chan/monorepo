/** 汎用アシスタント専用の同梱アイコン。自作エージェントの選択候補とは分ける */
export const BUILTIN_AGENT_PRESET = {
  id: "robot",
  label: "汎用アシスタント",
  src: "/agent-icons/robot.webp",
} as const;

/**
 * 同梱のプリセットアイコン。`icon` には `preset:<id>` を保存し、表示先はこの一覧で解決する。
 * 画像は WebP（16 KiB 以下）を `client/public/agent-icons/` に置く (`docs/api-catalog.md#エージェント定義のアイコン`)。
 */
export const AGENT_PRESETS = [
  { id: "lantern-explorer", label: "ランタン探検家", src: "/agent-icons/lantern-explorer.webp" },
  { id: "cat-ear-agent", label: "猫耳", src: "/agent-icons/cat-ear-agent.webp" },
  { id: "pink-twin-tail", label: "ピンクツインテール", src: "/agent-icons/pink-twin-tail.webp" },
  { id: "goggle-agent", label: "ゴーグル", src: "/agent-icons/goggle-agent.webp" },
  { id: "witch", label: "魔女", src: "/agent-icons/witch.webp" },
  { id: "hooded-robot", label: "フードロボット", src: "/agent-icons/hooded-robot.webp" },
  { id: "flower-agent", label: "フラワー", src: "/agent-icons/flower-agent.webp" },
  { id: "fox-agent", label: "キツネ", src: "/agent-icons/fox-agent.webp" },
  { id: "scarf-robot", label: "マフラーロボット", src: "/agent-icons/scarf-robot.webp" },
  { id: "hamster-coder", label: "ハムスターコーダー", src: "/agent-icons/hamster-coder.webp" },
  { id: "cat-hood-agent", label: "猫フード", src: "/agent-icons/cat-hood-agent.webp" },
  { id: "panda-robot", label: "パンダロボット", src: "/agent-icons/panda-robot.webp" },
  { id: "glasses-agent", label: "メガネ", src: "/agent-icons/glasses-agent.webp" },
  { id: "sheep", label: "ヒツジ", src: "/agent-icons/sheep.webp" },
  { id: "blue-twin-tail", label: "ブルーツインテール", src: "/agent-icons/blue-twin-tail.webp" },
  { id: "hacker-robot", label: "ハッカーロボット", src: "/agent-icons/hacker-robot.webp" },
  { id: "angel", label: "天使", src: "/agent-icons/angel.webp" },
  { id: "demon", label: "悪魔", src: "/agent-icons/demon.webp" },
  { id: "explorer", label: "探検家", src: "/agent-icons/explorer.webp" },
  { id: "sprout-robot", label: "ふたばロボット", src: "/agent-icons/sprout-robot.webp" },
  { id: "office-agent", label: "オフィス", src: "/agent-icons/office-agent.webp" },
  { id: "rabbit", label: "ウサギ", src: "/agent-icons/rabbit.webp" },
  { id: "captain-robot", label: "船長ロボット", src: "/agent-icons/captain-robot.webp" },
  { id: "fox-mask-agent", label: "狐面", src: "/agent-icons/fox-mask-agent.webp" },
  { id: "astronaut", label: "宇宙飛行士", src: "/agent-icons/astronaut.webp" },
  { id: "shark-hood-agent", label: "サメフード", src: "/agent-icons/shark-hood-agent.webp" },
  { id: "maid", label: "メイド", src: "/agent-icons/maid.webp" },
  { id: "chef-robot", label: "シェフロボット", src: "/agent-icons/chef-robot.webp" },
  { id: "engineer", label: "エンジニア", src: "/agent-icons/engineer.webp" },
  { id: "medic", label: "メディック", src: "/agent-icons/medic.webp" },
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
