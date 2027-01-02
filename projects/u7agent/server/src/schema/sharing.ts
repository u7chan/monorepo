/** 共有コンテンツ (公開 / 停止 / サムネイル) の DTO。DTO のフィールド名と optional の扱いは client と揃える。 */
import { z } from "zod";
import { DANGEROUS_FILE_REASONS } from "../shared-content-detection";

/** 共有物の状態。値の正は `server/src/shared-content-repository.ts` の `SharedContentStatus` */
export const SharedContentStatusSchema = z.enum(["publishing", "published", "stopped", "failed"]);
export type SharedContentStatusValue = z.infer<typeof SharedContentStatusSchema>;
/**
 * 公開元の種類。`session-root` はセッションの作業フォルダ自身 (GUI の `index.html` 行からの入口)、
 * `directory` はその配下のディレクトリ。値の正は `server/src/shared-content-repository.ts` の `SharedContentSourceKind`
 */
export const SharedContentSourceKindSchema = z.enum(["directory", "session-root"]);
/** GET /api/shared-contents と GET /api/shared-contents/:id。provider 固有の ID とアカウントは返さない */
/**
 * 共有物のサムネイルのメタデータ。実体 (PNG) は `GET /api/shared-contents/:id/thumbnail` で別に取る。
 * `updatedAt` はキャッシュの版で、`?v=<updatedAt>` として URL に載せる。
 */
export const SharedContentThumbnailSchema = z.object({
  updatedAt: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  /** 公開の成功後に自動で撮った画像。`partial` は外部への通信を拒否していて、公開先と見た目が違い得る。null は利用者が保存した画像 */
  capture: z.enum(["full", "partial"]).nullable(),
});
export type SharedContentThumbnail = z.infer<typeof SharedContentThumbnailSchema>;
/** PUT /api/shared-contents/:id/thumbnail の応答。差し替えた行のメタをその場で返す */
export const SharedContentThumbnailResponseSchema = z.object({
  thumbnail: SharedContentThumbnailSchema,
});
export type SharedContentThumbnailResponse = z.infer<typeof SharedContentThumbnailResponseSchema>;
/** 名前から危険と判断したファイル。`path` は公開元からの相対パス */
export const SharedContentDangerousFileSchema = z.object({
  path: z.string(),
  reason: z.enum(DANGEROUS_FILE_REASONS),
});
export type SharedContentDangerousFile = z.infer<typeof SharedContentDangerousFileSchema>;
export const SharedContentResponseSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  name: z.string(),
  sourcePath: z.string(),
  sourceKind: SharedContentSourceKindSchema,
  provider: z.string(),
  status: SharedContentStatusSchema,
  publicUrl: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  publishedAt: z.number().nullable(),
  stoppedAt: z.number().nullable(),
  lastError: z.string().nullable(),
  /** 未設定は null。公開状態とは独立で、公開の操作を妨げない */
  thumbnail: SharedContentThumbnailSchema.nullable(),
  /** 自動撮影の待機中か撮影中。終わると `thumbnail` が変わり得る（失敗したら変わらない） */
  thumbnailCapturing: z.boolean(),
  /** 次の更新で使う追加除外（配信中の版とは限らない）。null は保存値の破損で、設定し直すまで更新できない */
  extraExcludeNames: z.array(z.string()).nullable(),
  /** 次の更新でも検出を解除するパス。null は保存値の破損で、設定し直すまで更新できない */
  releasedPaths: z.array(z.string()).nullable(),
  /**
   * 直近に送信した内容で自動除外したファイル。null は検出を通して送信したことがまだ無い。
   * `confirmed: false` は送信が成功で終わっておらず、公開中の版と一致するか分からない
   */
  autoExcluded: z
    .object({ files: z.array(SharedContentDangerousFileSchema), truncated: z.boolean(), confirmed: z.boolean() })
    .nullable(),
});
export type SharedContentResponse = z.infer<typeof SharedContentResponseSchema>;
/**
 * エージェントの公開ツールの承認カード。`agent` だけがエージェントの書いた文で、ほかは BFF が計算した事実。
 * 待機の記録とツール結果の `details` が同じ形を持ち、ライブ・resync・履歴がここから描く
 */
export const PublishApprovalSchema = z.object({
  /** 会話の作業フォルダからの相対パス。共有ダイアログを開く対象にも使う */
  directory: z.string(),
  /** ワークスペース root 相対の公開元 */
  sourcePath: z.string(),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("create") }),
    z.object({
      kind: z.literal("update"),
      id: z.string(),
      name: z.string(),
      publicUrl: z.string().nullable(),
      status: SharedContentStatusSchema,
    }),
  ]),
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  commonExcludeNames: z.array(z.string()),
  savedExcludeNames: z.array(z.string()),
  addedExcludeNames: z.array(z.string()),
  autoExcluded: z.object({ files: z.array(SharedContentDangerousFileSchema), truncated: z.boolean() }),
  /** 以前にユーザーが検出を解除していて、今回公開される危険ファイル */
  released: z.array(SharedContentDangerousFileSchema),
  agent: z.object({
    name: z.string().nullable(),
    excludes: z.array(z.object({ name: z.string(), reason: z.string() })),
  }),
  /** 承認した後の結末。待機中と「やめる」では載らない */
  result: z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("published"), id: z.string(), url: z.string() }),
      /** 公開されていないと確かめられた失敗 (受付の前か、照会で非公開と分かったもの) */
      z.object({ status: z.literal("failed"), message: z.string() }),
      /** 受付の後で結末を確かめられなかった。新しい版が公開されている可能性がある */
      z.object({
        status: z.literal("unconfirmed"),
        id: z.string(),
        url: z.string().nullable(),
        message: z.string(),
      }),
      /** 待っている間に公開対象が変わった。共有物には触れていない */
      z.object({ status: z.literal("changed"), message: z.string() }),
      /** 受付の後に停止した。公開処理は続いている */
      z.object({ status: z.literal("detached"), id: z.string() }),
    ])
    .optional(),
});
export type PublishApproval = z.infer<typeof PublishApprovalSchema>;
export type PublishApprovalResult = NonNullable<PublishApproval["result"]>;
export const SharedContentsResponseSchema = z.object({
  items: z.array(SharedContentResponseSchema),
});
export type SharedContentsResponse = z.infer<typeof SharedContentsResponseSchema>;
/** POST /api/shared-contents。directory はセッションの作業ディレクトリ相対 */
export const CreateSharedContentBodySchema = z.object({
  sessionId: z.string().min(1).max(64),
  directory: z.string().min(1).max(1024),
  name: z.string().max(100).optional(),
  /** この共有物だけで落とす名前。共通の除外に足すだけで、値の検証は service が持つ */
  extraExcludeNames: z.array(z.string()).optional(),
  /** 危険ファイルの検出を解除するパス (公開元からの相対)。検出だけに効き、名前の除外は打ち消さない */
  releasedPaths: z.array(z.string()).optional(),
});
export type CreateSharedContentBody = z.infer<typeof CreateSharedContentBodySchema>;
/** POST /api/shared-contents/:id/publish。どちらも省略は保存値の維持、配列は置き換え（空配列は「なし」） */
export const PublishSharedContentBodySchema = z.object({
  extraExcludeNames: z.array(z.string()).optional(),
  releasedPaths: z.array(z.string()).optional(),
});
export type PublishSharedContentBody = z.infer<typeof PublishSharedContentBodySchema>;
/**
 * POST /api/shared-contents/preview。追加除外は query の長さを超え得るため本文で受ける。
 * `id` を渡して追加除外・解除を省略すると、その共有物の保存値を使う
 */
export const PreviewSharedContentBodySchema = z.object({
  sessionId: z.string().min(1).max(64),
  directory: z.string().min(1).max(1024),
  id: z.string().min(1).max(64).optional(),
  extraExcludeNames: z.array(z.string()).optional(),
  releasedPaths: z.array(z.string()).optional(),
});
export type PreviewSharedContentBody = z.infer<typeof PreviewSharedContentBodySchema>;
/** PATCH /api/shared-contents/:id。表示名だけを変える (URL・状態・成果物は変えない) */
export const RenameSharedContentBodySchema = z.object({
  name: z.string().min(1).max(100),
});
export type RenameSharedContentBody = z.infer<typeof RenameSharedContentBodySchema>;
/** 作成・更新・再試行の受付応答。状態は GET で読む */
export const SharedContentMutationResponseSchema = z.object({
  id: z.string(),
  status: z.literal("publishing"),
});
export type SharedContentMutationResponse = z.infer<typeof SharedContentMutationResponseSchema>;
/** POST /api/shared-contents/:id/stop。停止は同期で確定する (200)。未公開の行は failed を返す */
export const SharedContentStopResponseSchema = z.object({
  id: z.string(),
  status: z.union([z.literal("stopped"), z.literal("failed")]),
});
export type SharedContentStopResponse = z.infer<typeof SharedContentStopResponseSchema>;
/**
 * POST /api/shared-contents/preview の応答。公開前の見え方を返す補助で、確定は公開ジョブの検証。
 * `limited` (413) のときは走査が終わっていないため、件数・サイズ・index.html の有無は `null` にする。
 */
export const SharedContentPreviewResponseSchema = z.object({
  sourcePath: z.string(),
  entries: z.number().int().nonnegative().nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  files: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative() })),
  truncated: z.boolean(),
  /** symlink / 特殊ファイル。公開されないことを GUI で説明するために返す */
  links: z.array(z.string()),
  linksTruncated: z.boolean(),
  oversizeFiles: z.array(z.string()),
  oversizeTruncated: z.boolean(),
  hasIndexHtml: z.boolean().nullable(),
  skipped: z.array(z.string()),
  /** 実効の除外名（共通と追加の和集合）。プレビューと公開が同じ値を使い、対象ディレクトリ自身の名前は落とす */
  excludeNames: z.array(z.string()),
  /** `excludeNames` の内訳。両方の層に入る名前は両方に出す */
  commonExcludeNames: z.array(z.string()),
  extraExcludeNames: z.array(z.string()),
  /**
   * 危険ファイルの検出。件数・サイズ・一覧は `files` を含めず `released` を含める。
   * `checked: false` は未確認 (旧サンドボックス / 上限超過) で、公開時の判定は省かれない
   */
  dangerous: z.object({
    checked: z.boolean(),
    files: z.array(SharedContentDangerousFileSchema),
    truncated: z.boolean(),
    released: z.array(SharedContentDangerousFileSchema),
  }),
  /** 合計サイズ・件数の上限超過。このとき一覧と index.html の有無は判定しない */
  limited: z.boolean(),
  /** 公開すると失敗する条件。問題なしと言い切らない (秘密値の検査は ZIP を読むまでできない) */
  problems: z.array(z.string()),
});
export type SharedContentPreviewResponse = z.infer<typeof SharedContentPreviewResponseSchema>;
