/** 会話データ (エクスポート・全削除) の DTO。フィールド名と optional の扱いは client と揃える。 */
import { z } from "zod";

export const ConversationExportFolderSchema = z.object({
  /** 表示用の名前 (会話のタイトルまたはプロジェクト名)。ID や絶対パスは載せない */
  label: z.string(),
  kind: z.enum(["workspace", "uploads", "project"]),
  bytes: z.number().int().nonnegative(),
  entries: z.number().int().nonnegative(),
  /** このフォルダを参照する会話の件数 (共有フォルダは 2 以上) */
  conversations: z.number().int().nonnegative(),
});
export type ConversationExportFolder = z.infer<typeof ConversationExportFolderSchema>;

/** GET /api/conversations/export/check と GET /api/sessions/:id/export/check */
export const ConversationExportCheckSchema = z.object({
  conversations: z.number().int().nonnegative(),
  /** 実行中・圧縮中・片付け待ちの会話。一括では直近の確定スナップショットで出し、単一では出せない */
  unavailable: z.number().int().nonnegative(),
  folders: z.array(ConversationExportFolderSchema),
  bytes: z.number().int().nonnegative(),
  entries: z.number().int().nonnegative(),
  limits: z.object({ bytes: z.number().int().positive(), entries: z.number().int().positive() }),
  fileName: z.string(),
  warnings: z.array(z.string()),
});
export type ConversationExportCheck = z.infer<typeof ConversationExportCheckSchema>;

export const ConversationResetScopeSchema = z.enum(["all", "space"]);
export type ConversationResetScope = z.infer<typeof ConversationResetScopeSchema>;

/** GET /api/conversations/reset/check。会話 0 件でも残存物があれば削除できる */
export const ConversationResetCheckSchema = z.object({
  sessions: z.number().int().nonnegative(),
  /** 実行中・圧縮中の会話。削除時に中断する */
  running: z.number().int().nonnegative(),
  /** 登録を解除するプロジェクト数 (実ディレクトリは消さない) */
  projects: z.number().int().nonnegative(),
  /** 削除する環境変数 (変数とシークレット) の件数 */
  variables: z.number().int().nonnegative(),
  /** 対象の追加スペース数 (`deleteSpaces` で行ごと消すか、枠を空で残す) */
  spaces: z.number().int().nonnegative(),
  /** 対象の会話に紐づく共有コンテンツ。公開中の URL は残り、更新はできなくなる */
  sharedContents: z.number().int().nonnegative(),
  /** 稼働中のデバッグ用サービス (未追跡を含む)。削除では止めない */
  debugServers: z.number().int().nonnegative(),
  /** 紐づく会話の無い作業フォルダ・添付・壊れた会話フォルダがあるか */
  orphans: z.boolean(),
  /** 削除できる中身があるか。会話 0 件でも残存物があれば true */
  deletable: z.boolean(),
});
export type ConversationResetCheck = z.infer<typeof ConversationResetCheckSchema>;

export const ConversationResetBodySchema = z.object({
  scope: ConversationResetScopeSchema,
  spaceId: z.string().optional(),
  /** 追加スペース自体も削除する (既定 false。false なら枠を空で残す) */
  deleteSpaces: z.boolean().optional(),
});
export type ConversationResetBody = z.infer<typeof ConversationResetBodySchema>;

export const ConversationResetResultSchema = z.object({
  /** false は一部が残った。再実行で残りだけを回収できる */
  complete: z.boolean(),
  deleted: z.object({
    sessions: z.number().int().nonnegative(),
    projects: z.number().int().nonnegative(),
    variables: z.number().int().nonnegative(),
    spaces: z.number().int().nonnegative(),
  }),
  /** 消せなかった対象。値は種別の固定文言で、パスや内部のエラー文言は載せない */
  failed: z.array(z.object({ target: z.string(), reason: z.string() })),
});
export type ConversationResetResult = z.infer<typeof ConversationResetResultSchema>;
