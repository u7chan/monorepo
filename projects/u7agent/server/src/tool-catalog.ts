/**
 * ツールレジストリ (利用者向け説明の正。モデル向け description は `remote-tools.ts` / `*-tool.ts` が正)。
 * 作業ツール名は `REMOTE_TOOL_NAMES` に揃え、`PI_AGENT_TOOLS` 設定ミス検出は `createRemoteToolDefinitions` に残す。
 */
import type { ImageToolAvailability } from "./images";
import type { ToolCatalogEntry, ToolGroup } from "./schema";

/** アプリ側の実効。エージェントの許可リストとの積を取る前に、アプリ自身がツールを公開しているか */
export interface ToolAvailability {
  /** `PI_AGENT_TOOLS` の実効 (tool-plan.ts の `configuredTools()`)。デプロイ側の上限 */
  sandboxTools: readonly string[];
  /** 画像の実効（選択 provider の認証と設定 ON の積）。理由は provider で分く */
  imageGeneration: ImageToolAvailability;
  /** 音声 / BGM の実効（OpenRouter キーと設定 ON の積） */
  contentGeneration: boolean;
  /** キーの行があるか。止まっている理由をキー未設定と設定 OFF で書き分ける */
  contentGenerationConfigured: boolean;
  /** Web 検索の実行時トグル。セッション作成時に読む */
  webSearch: boolean;
  serve: boolean;
  askUser: boolean;
  updatePlan: boolean;
  /** bash の外向き TCP 443 の承認を求められるか。許可リストでは外せないため一覧には載せない (docs/sandbox.md) */
  requestNetworkAccess: boolean;
  /** 静的成果物の公開を求められるか (サンドボックスの設定の有無。Cloudflare の資格情報は見ない) */
  publishStaticContent: boolean;
  /** GitHub のツールを使えるか (中継とサンドボックスの設定と通信ポリシー。設定画面のオン / オフは見ない) */
  githubPullRequest: boolean;
  investigate: boolean;
}

/** アプリ側の可否を引くキー。作業ツールは `sandboxTools` の一覧で決まるため持たない */
type AppGate = Exclude<
  keyof ToolAvailability,
  "sandboxTools" | "contentGenerationConfigured" | "imageGeneration" | "requestNetworkAccess"
>;

interface ToolRegistryEntry {
  name: string;
  description: string;
  group: ToolGroup;
  gate?: AppGate | "imageGeneration";
}

const TOOL_REGISTRY: readonly ToolRegistryEntry[] = [
  { name: "read", description: "ファイルの内容を読む（スキル本文の読み込みも含む）", group: "sandbox" },
  { name: "bash", description: "シェルコマンドを実行する", group: "sandbox" },
  { name: "edit", description: "既存ファイルの一部を置き換える", group: "sandbox" },
  { name: "write", description: "ファイルを作成・上書きする", group: "sandbox" },
  { name: "grep", description: "正規表現でファイルの中身を検索する", group: "sandbox" },
  { name: "find", description: "名前でファイルを探す", group: "sandbox" },
  { name: "ls", description: "ディレクトリの中身を一覧する", group: "sandbox" },
  { name: "web_search", description: "Web を検索して上位ページの抜粋を取る", group: "app", gate: "webSearch" },
  {
    name: "generate_image",
    description: "画像を生成・編集して作業フォルダへ保存する",
    group: "app",
    gate: "imageGeneration",
  },
  {
    name: "generate_speech",
    description: "音声を生成して作業フォルダへ保存する",
    group: "app",
    gate: "contentGeneration",
  },
  {
    name: "generate_bgm",
    description: "インストゥルメンタルBGMを生成してMP3を作業フォルダへ保存する",
    group: "app",
    gate: "contentGeneration",
  },
  {
    name: "serve",
    description: "アプリを起動・確認・停止する（UI 上の呼称は「サービス」）",
    group: "app",
    gate: "serve",
  },
  { name: "ask_user", description: "選択肢つきの質問をユーザーへ出す", group: "app", gate: "askUser" },
  {
    name: "update_plan",
    description: "作業の計画を TODO リストで示し、進み具合を更新する",
    group: "app",
    gate: "updatePlan",
  },
  {
    name: "publish_static_content",
    description: "静的な成果物を、ユーザーの承認を得て Cloudflare へ公開・更新する",
    group: "app",
    gate: "publishStaticContent",
  },
  {
    name: "github_pull_request",
    description: "会話で作った変更を、ユーザーの承認を得て GitHub の PR にする・作成済みの PR に追加する",
    group: "app",
    gate: "githubPullRequest",
  },
  {
    name: "github_read",
    description: "GitHub の PR と Issue の内容・差分・コメントを読み、Issue を探す（書き込みはしない）",
    group: "app",
    gate: "githubPullRequest",
  },
  {
    name: "github_comment",
    description: "ユーザーの承認を得て、GitHub の PR と Issue にコメントと、PR の指摘への返信を投稿する",
    group: "app",
    gate: "githubPullRequest",
  },
  {
    name: "github_review",
    description:
      "ユーザーの承認を得て、GitHub の PR に、行ごとの指摘を付けたレビューを投稿する（承認や変更の要求はしない）",
    group: "app",
    gate: "githubPullRequest",
  },
  {
    name: "github_issue",
    description: "ユーザーの承認を得て、GitHub の Issue を起票・更新する（題名・本文・ラベル・開閉）",
    group: "app",
    gate: "githubPullRequest",
  },
  { name: "investigate", description: "調査を子エージェントへ委譲する", group: "app", gate: "investigate" },
];

/** レジストリの全件。`available` は引数時点のアプリ側の実効で、エージェントの許可リストは掛けない */
export function toolCatalog(availability: ToolAvailability): ToolCatalogEntry[] {
  return TOOL_REGISTRY.map((entry) => {
    const base = { name: entry.name, description: entry.description, group: entry.group };
    if (!entry.gate) {
      return availability.sandboxTools.includes(entry.name)
        ? { ...base, available: true }
        : { ...base, available: false, reason: "deploy_allowlist" as const };
    }
    // 画像は選択 provider の認証が要る。止まっている理由は provider で分ける（Codex にキー登録を促さない）
    if (entry.gate === "imageGeneration") {
      const image = availability.imageGeneration;
      return image.enabled
        ? { ...base, available: true }
        : { ...base, available: false, reason: image.reason ?? "no_key" };
    }
    // コンテンツ生成だけは止まっている理由が 2 つある (キー未設定 / 設定で OFF)。キーの行があれば
    // 画面は「アプリ側で無効」と出せる
    if (entry.gate === "contentGeneration") {
      if (availability.contentGeneration) return { ...base, available: true };
      return {
        ...base,
        available: false,
        reason: availability.contentGenerationConfigured ? ("app_disabled" as const) : ("no_key" as const),
      };
    }
    return availability[entry.gate]
      ? { ...base, available: true }
      : { ...base, available: false, reason: "app_disabled" as const };
  });
}
