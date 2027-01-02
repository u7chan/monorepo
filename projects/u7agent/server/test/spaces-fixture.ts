import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createBffApp } from "../src/app";
import { createPlanToolDefinitions } from "../src/plan-tool";
import { createSandboxToolClientFromEnv } from "../src/sandbox/client";
import type { AskUserAnswer } from "../src/schema";
import { asPiBff, createStubPi, type StubAskUserRequest } from "./stub-pi";

const root = process.env.U7AGENT_FIXTURE_ROOT;
if (!root?.startsWith("/tmp/u7agent-spaces-e2e-") || root.includes("..")) {
  throw new Error("U7AGENT_FIXTURE_ROOT は mktemp で作成した /tmp/u7agent-spaces-e2e-* を指定してください");
}
const cwd = join(root, "workspace");
const store = join(root, "store");
await mkdir(store, { recursive: true });
const workspace = createSandboxToolClientFromEnv(process.env);
if (!workspace) throw new Error("別プロセスの一時サンドボックス URL / token が必要です");
// ask_user の待機は BFF の SessionStore が持つ。stub の質問をそこへ登録し、回答は通常の
// 回答 API から届くようにする。bff はこの後に作るので、生成後に差し込む
let askUserBridge: ((request: StubAskUserRequest) => Promise<AskUserAnswer[]>) | undefined;
const markdownStreamBody = [
  "# ストリーミング Markdown の確認",
  "",
  "長いコード・表・図を含む応答でも、表示の更新をまとめて解析回数を抑えます。",
  "ストリーミング中は 80ms 間隔で最新の表示へ追従し、確定時は残りを待たずに全文を表示します。",
  "",
  "## コード",
  "",
  "```ts",
  "export function streamingMarkdownPlan(input: PlanInput): Plan {",
  "  if (input.text === input.shown) return input.pending ? { type: 'cancel' } : { type: 'keep' }",
  "  if (!input.streaming) return { type: 'show' }",
  "  if (input.shown === '' || input.lastShownAt === 0) return { type: 'show' }",
  "  if (input.pending) return { type: 'keep' }",
  "  const wait = THROTTLE_MS - Math.max(0, input.now - input.lastShownAt)",
  "  return wait <= 0 ? { type: 'show' } : { type: 'schedule', delayMs: wait }",
  "}",
  "",
  "export function useStreamingMarkdownText(text: string, streaming: boolean): string {",
  "  const [shown, setShown] = useState(text)",
  "  const timer = useRef<number | null>(null)",
  "  const lastShownAt = useRef(0)",
  "  useEffect(() => {",
  "    if (!streaming) return",
  "    const plan = streamingMarkdownPlan({ text, shown, streaming, pending: timer.current !== null, lastShownAt: lastShownAt.current, now: Date.now() })",
  "    if (plan.type === 'schedule') timer.current = window.setTimeout(() => setShown(text), plan.delayMs)",
  "  }, [text, streaming, shown])",
  "  return streaming ? shown : text",
  "}",
  "```",
  "",
  "## 表",
  "",
  "| 場面 | 解析のタイミング | 表示の更新 |",
  "| --- | ---: | --- |",
  "| 受信ごと | delta ごと | 都度 |",
  "| 間引きあり | 80ms ごと | まとめて |",
  "| 確定時 | 1 回 | 即時 |",
  "",
  "## 図",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[SSE delta] --> B[本文の状態]",
  "  B --> C[表示の更新]",
  "  B --> D[確定した全文]",
  "  C --> E[Markdown 解析]",
  "  D --> E",
  "```",
  "",
  "$$",
  "\\sum_{i=1}^{n} \\frac{x_i}{n}",
  "$$",
].join("\n");
const markdownStreamChunks = markdownStreamBody.match(/[\s\S]{1,24}/g) ?? [];
const planSteps = [
  "既存のエクスポート処理と呼び出し元を調べる",
  "CSV の列と文字コードを決める",
  "変換処理を実装する",
  "ダウンロードのメニューに CSV を追加する",
  "引用符・改行・空の値を含むテストを追加する",
  "型チェックと全テストを実行する",
];
// 2 番目は「進行中」を経ずに完了させ、時間を測れない項目を再現する
const planCalls = [0, 2, 3, 4, 5, 6].map((done) => ({
  name: "update_plan",
  args: {
    items: planSteps.map((text, index) => ({
      text,
      status: index < done ? "completed" : index === done ? "in_progress" : "pending",
    })),
  },
  execute: async (toolCallId: string, args: unknown, sessionId: string) => {
    const [definition] = createPlanToolDefinitions({
      enabled: true,
      sessionId,
      masker: pi.secretMasker,
      host: bff.store.planHost(),
    });
    return definition.execute(toolCallId, args as never, undefined, undefined, undefined as never);
  },
}));
const planScenario = {
  prompt: "計画して",
  calls: planCalls,
  reply: "CSV のエクスポートを追加しました。",
  callDelayMs: Number(process.env.U7AGENT_FIXTURE_PLAN_DELAY_MS) || 2500,
};
const pi = Object.assign(
  createStubPi({
    chunkDelayMs: 150,
    // 質問カードの受入用: このターンで質問して回答を待つ。回答は通常の回答 API から届く
    askUserTurn: {
      prompt: "質問して",
      questions: [
        {
          question: "thinking の末尾をどこまで出すか",
          header: "表示範囲",
          options: [
            { label: "末尾 2 行", description: "固定領域に収める" },
            { label: "全文", description: "別枠で開く" },
          ],
        },
      ],
      reply: "回答を受け取りました。末尾 2 行の表示を続けます。",
    },
    onAskUser: (request) => askUserBridge?.(request) ?? Promise.resolve([]),
    // 状態行の受入用: 実モデルの代わりに investigate の呼び出しと進捗を流す。trigger を付けて
    // この依頼文のときだけ流す (他のシナリオの先頭で phase を tool に奪わない)
    investigateProgress: {
      trigger: "リポジトリの docs 構成を調べ、investigate の記述箇所を報告して",
      prompt: "リポジトリの docs 構成を調べ、investigate の記述箇所を報告して",
      progress: [
        "grep -rn investigate docs/",
        "grep -rn investigate docs/\nREADME.md と subagent.md に記述があります",
        "grep -rn investigate docs/\nREADME.md と subagent.md に記述があります\n結論: 索引は docs/README.md、契約は docs/subagent.md にあります",
      ],
      result: "結論: 索引は docs/README.md、契約は docs/subagent.md にあります",
    },
    // ライブのツール履歴ターン集約受入用: 「応答ごとツール」でツールごとに本文なし応答を 1 通ずつ積む
    bodylessToolRounds: [
      {
        prompt: "応答ごとツール",
        calls: [
          { name: "read", args: { path: "client/src/hooks/chatReducer.ts" }, result: "チャット状態の reducer" },
          { name: "bash", args: { command: "pnpm -C client test:unit" }, result: "テストは成功しました" },
          { name: "grep", args: { command: "grep -rn TurnHost client/src" }, result: "一致はありませんでした" },
        ],
        reply: "3 つのツールを順に実行しました。結果は上のツール履歴にまとまっています。",
        callDelayMs: 600,
      },
      planScenario,
    ],
    toolBurst: [
      {
        prompt: "BGMバッジ",
        reply: "合成fixtureのBGMです。保存先: generated/bgm-racing.mp3（実API生成ではありません）",
        calls: [
          {
            name: "generate_bgm",
            args: { prompt: "明るいレースゲーム" },
            at: 0,
            endAt: 900,
            result:
              "モデル: google/lyria-3-clip-preview\nBGMを生成して保存しました: generated/bgm-racing.mp3\n形式: MP3\n本文には、この実保存パスを示してください。",
          },
        ],
      },
      {
        prompt: "BGM混在",
        calls: [
          {
            name: "generate_bgm",
            args: { prompt: "1本目" },
            at: 0,
            endAt: 600,
            result:
              "モデル: google/lyria-3-clip-preview\nBGMを生成して保存しました: generated/bgm-racing.mp3\n形式: MP3\n",
          },
          {
            name: "generate_bgm",
            args: { prompt: "2本目" },
            at: 200,
            endAt: 900,
            result:
              "モデル: google/lyria-3-clip-preview\nBGMを生成して保存しました: generated/bgm-racing-1.mp3\n形式: MP3\n",
          },
          {
            name: "generate_speech",
            args: { text: "TTS" },
            at: 1000,
            endAt: 1500,
            result:
              "モデル: google/gemini-3.8-flash-tts\nボイス: Kore\n音声を生成して保存しました: generated/night-platform-cat-intro.mp3\n",
          },
        ],
      },
      {
        prompt: "BGM失敗",
        calls: [
          {
            name: "generate_bgm",
            args: { prompt: "異常終了" },
            at: 0,
            endAt: 800,
            isError: true,
            result:
              "BGM生成に失敗しました。課金されている可能性があります。明示的な再依頼なしに再生成しないでください。",
          },
        ],
      },
      {
        prompt: "連続ツール",
        calls: [
          { name: "read", args: { path: "client/src/lib/liveToolCall.ts" }, at: 0, endAt: 120 },
          { name: "bash", args: { command: "pnpm -C client test:unit" }, at: 220, endAt: 400 },
          { name: "read", args: { path: "docs/frontend.md" }, at: 480, endAt: 620 },
          { name: "edit", args: { path: "client/src/components/Composer.tsx" }, at: 700, endAt: 900 },
          { name: "bash", args: { command: "git diff --stat" }, at: 980, endAt: 1080 },
          // 並列 (同じ時刻に始まる) の 2 件
          { name: "grep", args: { command: "grep -rn liveToolStatus client/src" }, at: 1060, endAt: 1240 },
          { name: "read", args: { path: "client/src/styles/index.css" }, at: 1060, endAt: 1300 },
          { name: "bash", args: { command: "pnpm check" }, at: 1400, endAt: 1900 },
        ],
      },
      // 長い thinking の後にツール実行へ移るターン (2 行領域が閉じずに text だけ消えることの受入)
      {
        prompt: "長い思考",
        calls: [{ name: "bash", args: { command: "pnpm check" }, at: 0, endAt: 1200 }],
        reply: "思考の末にツールを 1 回実行し、結果を本文にまとめました。合成 fixture の応答です。",
      },
      // 最後のツールの後に start と end が同じ時刻の one-shot 行を 1 本だけ流す再現
      // (本文に「高速ツール」で発動)。状態行が最後の 1 件を取りこぼさないかの受入に使う
      {
        prompt: "高速ツール",
        calls: [{ name: "bash", args: { command: "sleep 1" }, at: 0, endAt: 900 }],
        trailingOneShot: { afterMs: 100, name: "bash", args: { command: "echo fast-one-shot" } },
      },
      // 生成バッジ・モデルキャプション受入用 (実 API は呼ばず結果本文をそのまま流す。
      // docs/image-generation.md / docs/speech-generation.md「チャットのバッジ」)
      {
        prompt: "画像バッジ",
        reply:
          "夜の駅のホームに立つ黒猫のイラストなのだ。\n\n" +
          "![夜の駅のホームに立つ黒猫](generated/night-platform-cat.png)\n\n" +
          "落ち着いた色に寄せてみたのだ。",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "夜の駅のホームに立つ黒猫、落ち着いた色調" },
            at: 0,
            endAt: 1200,
            result:
              "モデル: openai/gpt-image-2\n" +
              "画像を生成して保存しました: generated/night-platform-cat.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/night-platform-cat.png) で示してください。",
          },
        ],
      },
      // 本文を持たないターン (画像だけの回答)。バッジ行とツール履歴の下端罫線の間隔の受入用
      {
        prompt: "画像バッジ本文なし",
        reply: "",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "夜の駅のホームに立つ黒猫、落ち着いた色調" },
            at: 0,
            endAt: 1200,
            result:
              "モデル: openai/gpt-image-2\n" +
              "画像を生成して保存しました: generated/night-platform-cat.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/night-platform-cat.png) で示してください。",
          },
        ],
      },
      {
        prompt: "成果物リンク",
        calls: [],
        reply:
          "できたのだ。成果物は `月次レポート.xlsx`（生成スクリプトは `build_report.py`）なのだ。\n\n" +
          "- 別の書き方: `./月次レポート.xlsx`\n" +
          "- サブフォルダの中: `out/月次レポート.xlsx`\n" +
          "- 隣り合う参照: `月次レポート.xlsx` `build_report.py`\n" +
          "- 表記ゆれ（濁点の結合）: `\u00C5.xlsx`\n" +
          "- 実在しない名前: `なし.xlsx`\n" +
          "- リンク: [月次レポート](月次レポート.xlsx)\n\n" +
          "| ファイル | 内容 |\n| --- | --- |\n| `月次レポート.xlsx` | 月ごとの集計表 |\n",
      },
      {
        prompt: "音声バッジ",
        calls: [
          {
            name: "generate_speech",
            args: { text: "夜のホームに、一匹の黒猫が座っています。" },
            at: 0,
            endAt: 900,
            result:
              "モデル: google/gemini-3.8-flash-tts\n" +
              "ボイス: Kore\n" +
              "音声を生成して保存しました: generated/night-platform-cat-intro.mp3\n" +
              "本文に示すときは、このパス (generated/night-platform-cat-intro.mp3) を示してください。",
          },
        ],
      },
      // モデル行を書く前のセッション (結果本文にモデル行が無い) の再現。F5 の復元でも何も出ないこと
      {
        prompt: "モデル行なし",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "昔の生成" },
            at: 0,
            endAt: 600,
            result:
              "画像を生成して保存しました: generated/legacy-cat.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/legacy-cat.png) で示してください。",
          },
        ],
      },
      // 失敗したカード (throw は結果本文を残さない) の再現
      {
        prompt: "生成失敗",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "混雑しているとき" },
            at: 0,
            endAt: 800,
            isError: true,
            result: "画像生成が混雑しています（レート制限またはプロバイダー障害）",
          },
        ],
      },
      // 1 つのターンで別モデルの画像を 2 枚。ヘッダは「複数モデル」、行はそれぞれのモデルになる
      {
        prompt: "複数モデル",
        reply: "2 枚できたのだ。\n\n![1 枚目](generated/cat-a.png)\n\n![2 枚目](generated/cat-b.png)",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "1 枚目" },
            at: 0,
            endAt: 1100,
            result:
              "モデル: openai/gpt-image-2\n" +
              "画像を生成して保存しました: generated/cat-a.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/cat-a.png) で示してください。",
          },
          {
            name: "generate_image",
            args: { prompt: "2 枚目" },
            at: 1200,
            endAt: 2300,
            result:
              "モデル: black-forest-labs/flux-2-pro\n" +
              "画像を生成して保存しました: generated/cat-b.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/cat-b.png) で示してください。",
          },
        ],
      },
      // 生成音声のプレイヤーの受入用。再生には実ファイルが要る (stub は結果本文しか流さない) ので、
      // 一時ワークスペースへ mp3 / wav を置いてから使う
      {
        prompt: "音声2本",
        calls: [
          {
            name: "generate_speech",
            args: { text: "夜のホームに、一匹の黒猫が座っています。" },
            at: 0,
            endAt: 900,
            result:
              "モデル: google/gemini-3.8-flash-tts\n" +
              "ボイス: Kore\n" +
              "音声を生成して保存しました: generated/night-platform-cat-intro.mp3\n" +
              "本文に示すときは、このパス (generated/night-platform-cat-intro.mp3) を示してください。",
          },
          {
            name: "generate_speech",
            args: { text: "同じ紹介文の wav 版です。" },
            at: 1000,
            endAt: 1900,
            result:
              "モデル: google/gemini-3.8-flash-tts\n" +
              "ボイス: Zephyr\n" +
              "音声を生成して保存しました: generated/night-platform-cat-intro.wav\n" +
              "本文に示すときは、このパス (generated/night-platform-cat-intro.wav) を示してください。",
          },
        ],
      },
      // モデル行を書く前のセッションの音声。パスは残っているがプレイヤーもバッジも出ない
      {
        prompt: "音声モデル行なし",
        calls: [
          {
            name: "generate_speech",
            args: { text: "昔の音声です。" },
            at: 0,
            endAt: 700,
            result:
              "音声を生成して保存しました: generated/legacy-intro.mp3\n" +
              "本文に示すときは、このパス (generated/legacy-intro.mp3) を示してください。",
          },
        ],
      },
      // 失敗した音声 (throw は結果本文を残さない) ではプレイヤーが出ない
      {
        prompt: "音声失敗",
        calls: [
          {
            name: "generate_speech",
            args: { text: "混雑しているとき" },
            at: 0,
            endAt: 800,
            isError: true,
            result: "音声生成が混雑しています（レート制限またはプロバイダー障害）",
          },
        ],
      },
      // 検索プロバイダーのチップの受入用。結果本文の 2 行目に provider 行を入れたものを流す
      // (docs/web-search.md の「チャットのチップ」)。実 API は呼ばない
      {
        prompt: "検索チップ",
        calls: [
          {
            name: "web_search",
            args: { query: "u7agent の web_search" },
            at: 0,
            endAt: 900,
            result:
              "現在日時: 2026-10-07 (Asia/Tokyo)\n" +
              "検索プロバイダー: Exa\n" +
              "出典:\n" +
              "[1] u7agent — https://example.test/u7agent\n" +
              "\n" +
              "[1] u7agent — https://example.test/u7agent\n抜粋です。",
          },
        ],
      },
      {
        prompt: "検索失敗",
        calls: [
          {
            name: "web_search",
            args: { query: "混雑しているとき" },
            at: 0,
            endAt: 800,
            isError: true,
            result:
              "現在日時: 2026-10-07 (Asia/Tokyo)\n" +
              "検索プロバイダー: Tavily\n" +
              "検索プロバイダーのAPIキーが未設定です。設定 → Web 検索 を開いて登録してください。",
          },
        ],
      },
      // 同じターンに生成と検索が混ざったときのヘッダ (生成モデルと provider のチップが同居する)
      {
        prompt: "検索と生成",
        calls: [
          {
            name: "generate_image",
            args: { prompt: "夜の駅のホームに立つ黒猫、落ち着いた色調" },
            at: 0,
            endAt: 600,
            result:
              "モデル: openai/gpt-image-2\n" +
              "画像を生成して保存しました: generated/night-platform-cat.png\n" +
              "本文に示すときは Markdown 画像 ![alt](generated/night-platform-cat.png) で示してください。",
          },
          {
            name: "web_search",
            args: { query: "夜のホームの写真" },
            at: 700,
            endAt: 1400,
            result:
              "現在日時: 2026-10-07 (Asia/Tokyo)\n" +
              "検索プロバイダー: Tavily\n" +
              "出典:\n" +
              "[1] Night platform — https://example.test/night-platform\n" +
              "\n" +
              "[1] Night platform — https://example.test/night-platform\n抜粋です。",
          },
        ],
      },
      // 別ターンでの再掲と cp したコピー。生成カードを 1 枚も流さないターンなのでキャプションが出ない
      {
        prompt: "画像再掲",
        reply:
          "前の画像をもう一度出すのだ。\n\n" +
          "![再掲](generated/night-platform-cat.png)\n\n" +
          "コピーはこちらなのだ。\n\n" +
          "![コピー](generated/cat-copy.png)",
      },
    ],
    // 自動 (preflight) 圧縮の受入用: 本文に「自動圧縮」を含めて送ると、user message を積む前に
    // 1 回だけ圧縮が走る (区切りとターン終端の両方が出る)
    preflightCompaction: { prompt: "自動圧縮", compaction: { reason: "threshold" } },
    // 手動圧縮の受入用: 1 回目は成功、2 回目は失敗 (too-small で区切りも所要時間も出ない)。
    // 3 回目以降は manualCompaction (未指定 = 成功) に戻る
    manualCompactions: [{ reason: "manual" }, { reason: "manual", failure: "too-small" }],
    // 履歴ページの窓 (50 item) より長いターンの受入用: 本文に「長いターン」を含めて送ると 1 run で
    // 本文あり応答を 55 件積む (完了後の F5 で結末が出ることを見る)
    longTurn: { prompt: "長いターン", rounds: 55, roundDelayMs: 120 },
    // ストリーミング Markdown の受入用: 本文に「長いMarkdown」を含めて送ると、コード・表・図を
    // 含む長い本文を 24 文字ずつ流す (表示の間引きと確定時の全文反映を実ブラウザーで見る)
    markdownStream: [{ prompt: "長いMarkdown", chunks: markdownStreamChunks, chunkDelayMs: 20 }],
    // thinking 末尾受入用: 「長い思考」で 14 回 delta (8 件目の後に 2 秒無音)。
    // ツール → 本文へ移るため、2 行領域が閉じずに text だけ消えることを確認できる
    liveThinking: [
      {
        prompt: "長い思考",
        chunks: Array.from(
          { length: 14 },
          (_, index) =>
            `検討 ${index + 1}: 状態行の下に置く 2 行の固定領域は、行数と文字数で高さが変わらないようにする。` +
            "折り返しの上限を決め、上端をクリップして下端を揃え、phase が変わっても領域を閉じない。",
        ),
        chunkDelayMs: 700,
        silence: { afterIndex: 7, ms: 2000 },
      },
      // 本文 → thinking → 本文の再開 (commentary → reasoning)。同じ assistant 応答の途中で
      // 2 つ目の thinking ブロックが始まり、phase と末尾が thinking へ戻る
      {
        prompt: "思考の再開",
        chunks: [
          "最初の確認: 入力の順序を確かめる。",
          "次に、本文を書いてからもう一度考える経路を確かめる。",
          "ここで一度本文を書く。",
        ],
        resumeChunks: ["本文の後に再開した思考。", "phase が thinking に戻ることを確かめる。"],
        resumeAfterText: true,
        chunkDelayMs: 600,
      },
      // 質問カードへ入る前に thinking を流す (2 行領域を開いたまま question へ移る)
      {
        prompt: "質問して",
        chunks: ["質問を組み立てる。", "選択肢を 2 つに絞る。"],
        chunkDelayMs: 600,
      },
    ],
  }),
  { cwd, sandboxConfigured: true },
);
// workspace を渡すと env 由来のサンドボックスは作られないため、引き継ぎの物理移動とメモの読み書きは別の口として渡す
// (渡さないと受入の「⋯ から会話を引き継ぐ」が必ず 503 になる)
const bff = await createBffApp({
  cwd,
  sessionStoreDir: store,
  workspace,
  // 実行環境の診断タブも同じ一時サンドボックスへ向ける (workspace を渡すと env 由来の
  // 診断クライアントが作られないため、明示的に注入する)
  runtimeDiagnostics: workspace,
  moveSandbox: workspace,
  handoffSandbox: workspace,
  // 共有の公開前プレビュー (計画) も同じ口から引く。渡さないとダイアログのプレビューが必ず 503 になる
  previewSandbox: workspace,
  // 設定 → スキルの共通スキル CRUD も同じ口から引く。渡さないと作成・保存・削除が必ず 503 になる
  skillSandbox: workspace,
  // スキルのエクスポート / インポートも同じ口から引く。渡さないと GUI の持ち出しと取り込みが必ず 503 になる
  skillArchiveSandbox: workspace,
  // 会話のエクスポート / 全削除は capability の確認が通らないと 503 になる。渡さないと GUI で一切試せない
  capabilitySandbox: workspace,
  // 公開サービスの確認 (スペース削除の 409) も同じ口から引く。渡さないと削除が必ず 503 になる
  serveSandbox: workspace,
  imageCatalogFetch: async () => Response.json({ data: [{ id: "openai/gpt-image-2", name: "GPT Image 2" }] }),
  speechCatalogFetch: async () =>
    Response.json({
      data: [
        {
          id: "google/gemini-3.8-flash-tts",
          name: "Google: Gemini 3.8 Flash TTS",
          supported_voices: ["Kore", "Zephyr"],
        },
      ],
    }),
  pi: asPiBff(pi),
});
// stub の ask_user を BFF の待機へ繋ぐ。回答は GUI から通常の回答 API へ POST される
askUserBridge = (request) => {
  const record = bff.store.get(request.sessionId);
  if (!record) return Promise.resolve([]);
  return bff.store.askQuestion(record, request.toolCallId, request.questions, request.signal);
};
if (bff.store.list("default").length === 0) {
  const session = await bff.store.create({});
  await bff.store.setTitle(session.id, "通常の会話");
}
const server = serve({ fetch: bff.app.fetch, hostname: "127.0.0.1", port: Number(process.env.PORT) || 17990 });
console.log(`[spaces fixture] stub pi / store: ${store} / workspace: ${cwd}`);
const shutdown = async () => {
  server.close();
  await bff.close();
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
