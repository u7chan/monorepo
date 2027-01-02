import { Hono } from "hono";
import { compress } from "hono/compress";
import { HTTPException } from "hono/http-exception";
import type { Env, MiddlewareHandler, Schema } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { zValidator } from "@hono/zod-validator";
import type { AppDb } from "./app-db";
import { createBffContext } from "./bootstrap";
import type { CreateBffAppOptions } from "./bootstrap";
import { serverBuildId } from "./build-id";
import { DEFAULT_FILE_PREVIEW_PORT } from "./file-preview-port";
import { bodyGuard, jsonBodyValidator, messageFor, requestBodyValidationHook, statusCodeOf } from "./http";
import { mutationOriginGuard, sameOriginOnlyGuard } from "./mutation-origin";
import { DEFAULT_PREVIEW_PORT } from "./preview-port";
import { createArchiveRoutes } from "./routes/archive";
import { createBackupRoutes } from "./routes/backup";
import { createConversationRoutes, resetBlockGuard } from "./routes/conversations";
import { createConversationReset } from "./conversations/reset-service";
import { createCatalogRoutes } from "./routes/catalog";
import { createPromptRoutes } from "./routes/prompts";
import { createFileRoutes } from "./routes/files";
import { createHealthRoutes } from "./routes/health";
import { createCloudflareSettingsRoutes } from "./routes/cloudflare";
import { createSharedContentRoutes } from "./routes/shared-contents";
import { createSourceIconRoutes } from "./routes/source-icons";
import { createSourceIconsService } from "./source-icons";
import { createSharedContentExclusionsRoutes } from "./routes/shared-content-exclusions";
import { createContentSettingsRoutes } from "./routes/content";
import { createNotificationRoutes } from "./routes/notifications";
import { createModelSettingsRoutes } from "./routes/models";
import { createRuntimeRoutes } from "./routes/runtime";
import { createSecretRoutes } from "./routes/secrets";
import { createServeRoutes } from "./routes/serve";
import { createSkillFileRoutes } from "./routes/skill-files";
import { createSkillSourceRoutes } from "./routes/skill-sources";
import { createGithubClient } from "./github-repository";
import { createSessionRoutes } from "./routes/sessions";
import { createWebSearchSettingsRoutes } from "./routes/web-search";
import { createVoiceInputRoutes } from "./routes/voice-input";
import { createGithubSettingsRoutes } from "./routes/github-settings";
import { createGithubPublishRoutes } from "./routes/github-publish";
import { createTitleSummaryRoutes } from "./routes/title-summary";
import { createGitSettingsRoutes } from "./routes/git-settings";
import { createSecretScope } from "./secrets";
import { createSpaceDelete } from "./space-delete";
import { SpaceStore } from "./spaces";
import { sessionSpaceGuard, spaceContextGuard } from "./space-context";
import { DEFAULT_CLIENT_DIST_DIR, serveClientAssets } from "./static";
import {
  AnswerQuestionBodySchema,
  ApproveNetworkAccessBodySchema,
  CreateSharedContentBodySchema,
  PreviewSharedContentBodySchema,
  PublishSharedContentBodySchema,
  RenameSharedContentBodySchema,
  CreateContentTrialBodySchema,
  CreateSpaceBodySchema,
  CreateAgentBodySchema,
  CreateUploadedAgentIconBodySchema,
  CreateCustomProviderBodySchema,
  CustomProviderProbeBodySchema,
  CreatePromptBodySchema,
  CreateSecretBodySchema,
  CreateSessionBodySchema,
  ConversationResetBodySchema,
  ApplySkillSourceBodySchema,
  CreateFileSkillBodySchema,
  PreviewSkillSourceBodySchema,
  ClearSessionHistoryBodySchema,
  ResetSessionContextBodySchema,
  ForkSessionBodySchema,
  MoveSessionBodySchema,
  PostMessageBodySchema,
  RenameFileBodySchema,
  RenameSpaceBodySchema,
  ReorderAgentsBodySchema,
  ReorderPromptsBodySchema,
  ReorderSecretsBodySchema,
  ReorderSpacesBodySchema,
  UpdateAgentBodySchema,
  UpdateArchiveSettingsBodySchema,
  UpdateContentEnabledBodySchema,
  UpdateContentCostBodySchema,
  UpdateContentImageBodySchema,
  UpdateContentImageProviderBodySchema,
  UpdateContentKeyBodySchema,
  UpdateCloudflareSettingsBodySchema,
  UpdateContentSpeechBodySchema,
  UpdateCustomProviderBodySchema,
  UpdateModelAvailabilityBodySchema,
  PushDeviceBodySchema,
  PushSubscriptionBodySchema,
  PushViewingBodySchema,
  UpdateNotificationsBodySchema,
  UpdateProviderKeyBodySchema,
  UpdateTitleSummaryBodySchema,
  UpdateGitSettingsBodySchema,
  UpdateWebSearchBodySchema,
  UpdateWebSearchKeyBodySchema,
  UpdateWebSearchProviderBodySchema,
  UpdateVoiceInputKeyBodySchema,
  ApproveGithubPullRequestBodySchema,
  CompleteGithubManifestBodySchema,
  DeclineGithubPullRequestBodySchema,
  GithubPinBodySchema,
  PutGithubAppBodySchema,
  PutGithubPublishBodySchema,
  PutSourceIconBodySchema,
  SetGithubPinBodySchema,
  WebSearchTestBodySchema,
  UpdateProviderMemoBodySchema,
  UpdatePromptBodySchema,
  UpdateSharedContentExclusionsBodySchema,
  SubmitOAuthLoginCodeBodySchema,
  SubmitOAuthLoginSelectBodySchema,
  UpdateSecretBodySchema,
  UpdateSessionAgentBodySchema,
  UpdateSessionGithubPublishBodySchema,
  UpdateSessionNetworkApprovalBodySchema,
  UpdateSessionNotifyBodySchema,
  UpdateSessionPinnedBodySchema,
  UpdateSessionSettingsBodySchema,
  UpdateSessionTitleBodySchema,
  SaveFileSkillBodySchema,
  ServeStartBodySchema,
  ServeStopBodySchema,
  RuntimeDebugServeStopBodySchema,
  RuntimeServeStartBodySchema,
  RuntimeServeStopBodySchema,
  ServeTunnelStartBodySchema,
} from "./schema";

// client は本ファイルを型ソースとして参照するため DTO 型を再配布する
export * from "./schema";
export type { CreateBffAppOptions };

/**
 * アプリ DB が開けないときは空に落とさず 503 を返す (会話ストアの storeError と同じ規約)。
 * `notStored` の変更系ルートは未変更を示す `{ error, state: "not_stored" }` で返す。
 */
function appDataGuard(appDb: AppDb, { notStored = false }: { notStored?: boolean } = {}): MiddlewareHandler {
  return async (c, next) => {
    if (!appDb.status().ok) {
      // 一過性の失敗から戻れるように、失敗状態のときだけ軽く読み直す (成功したら解除される)
      try {
        appDb.probe();
      } catch {
        const { error } = appDb.status();
        const body = { error: `アプリデータ（SQLite）を利用できません: ${error ?? "unknown error"}` };
        return notStored ? c.json({ ...body, state: "not_stored" as const }, 503) : c.json(body, 503);
      }
    }
    await next();
  };
}

/** raw 本文の受け方とガードの掛かり方を含む、ルート登録に必要な一式 */
type BffRoutes = ReturnType<typeof createBffRoutes>;

/**
 * BFF の Hono アプリを組む。ルートは同じインスタンスへ登録フェーズの順で足す
 * (`AppType` はこの戻り値の `app` から推論され、client の `hc` が依存する)。
 */
export async function createBffApp(opts: CreateBffAppOptions = {}) {
  const context = await createBffContext(opts);
  const routes = createBffRoutes(context, opts);
  // 同じインスタンスへ、フェーズの順に登録する。Hono は登録順に照合するので、この順序が契約
  // (raw 本文のルートは bodyGuard より前、`PATCH /api/spaces/order` は `:id` より前)。
  const entry = useEntryGuards(new Hono(), routes);
  const raw = registerRawBodyRoutes(entry, routes);
  const guarded = useBodyGuards(raw, routes);
  const routed = registerDomainRoutes(guarded, routes);
  const app = registerFallbacks(routed, routes);

  // プレビュー専用リスナー (別オリジン)。HTML 文書とその兄弟アセットのルートだけを載せ、
  // 書き込み系 API を置かない (storage を有効にした文書からアプリの面を叩けないようにする)。
  const previewApp = new Hono().get("/api/files/html/:path{.+}", routes.previewFileRoutes.html);

  const {
    store,
    catalog,
    prompts,
    pi,
    initError,
    sessionStore,
    appDb,
    notifications,
    archiveSettings,
    modelSettings,
    oauthLogin,
    contentSettings,
    contentTrials,
    webSearchSettings,
    webSearchTest,
    voiceInputSettings,
    voiceInputSession,
    githubSettings,
    githubPublish,
    titleSummarySettings,
    gitSettings,
    serve,
    serveTunnel,
    cloudflared,
    secrets,
    cloudflareSettings,
    cloudflareConnection,
    sharedContents,
    sharedContentExclusions,
  } = context;

  return {
    app,
    /** 別オリジンで配るプレビュー リスナー (server/src/index.ts が 2 本目の serve() に渡す) */
    previewApp,
    store,
    catalog,
    prompts,
    pi,
    initError,
    sessionStore,
    appDb,
    notifications,
    archiveSettings,
    modelSettings,
    oauthLogin,
    contentSettings,
    contentTrials,
    webSearchSettings,
    webSearchTest,
    voiceInputSettings,
    voiceInputSession,
    githubSettings,
    githubPublish,
    titleSummarySettings,
    gitSettings,
    serve,
    serveTunnel,
    cloudflared,
    secrets,
    cloudflareSettings,
    cloudflareConnection,
    sharedContents,
    sharedContentExclusions,
    close: async () => {
      // 資格情報の書込み (OAuth のトークン更新) を中断すると、更新済みの refresh token を保存できず
      // 次回起動が invalid_grant になる。プロセス終了前に完了を待つ
      await pi?.modelRuntime.settleCredentialWrites();
      // 実行中の試行はプロセスの close でだけ interrupt する (リクエストの signal には結び付けない)
      await contentTrials.close();
      // 未完了の送信結果は記録しない (プロセス終了時に破棄する)
      notifications.close();
      await serveTunnel.shutdown();
      await store.close();
      appDb.close();
    },
  };
}

export type AppType = Awaited<ReturnType<typeof createBffApp>>["app"];

/** 0. 全 API の入口ガード。raw 本文のルートにも掛けるので最初に置く */
function useEntryGuards<E extends Env, S extends Schema>(app: Hono<E, S>, routes: BffRoutes) {
  const { mutationOrigin, resetBlock, sessionSpace } = routes;
  // SSE・部分応答・圧縮済みの形式は middleware 側が対象外にする
  app.use("*", compress());
  // 全削除の実行中は、会話に触れる変更系を入口で断る (オリジンの検証より後、スペースの解決より前)
  return app.use("/api/*", mutationOrigin).use("/api/*", resetBlock).use("/api/sessions/*", sessionSpace);
}

/** 1. raw 本文を受けるルート。`bodyGuard` が本文を読み切る前に登録する */
function registerRawBodyRoutes<E extends Env, S extends Schema>(app: Hono<E, S>, routes: BffRoutes) {
  const {
    appDataMutation,
    sameOriginOnly,
    fileRoutes,
    skillFileRoutes,
    backupRoutes,
    sessionRoutes,
    sharedContentRoutes,
    voiceInputRoutes,
  } = routes;
  const withRawBody = app
    // 設定 → ファイル のドラッグ＆ドロップは本文を raw で流すため、bodyGuard より先に登録する
    .post("/api/files/upload", (c) => fileRoutes.upload(c))
    // bodyGuard は本文を最長 64 KiB で読み切って text 化するため、raw で受けるアップロードは先に登録する
    .post("/api/sessions/:id/files", (c) => sessionRoutes.uploadFile(c))
    // スキルの取り込みも raw の ZIP を中継する (JSON 化されると展開できない)
    .post("/api/skills/files/import", (c) => skillFileRoutes.import(c))
    // バックアップの復元も raw の ZIP を受ける。plan (dryRun) と apply が同じ本文を通る
    .post("/api/backup/restore", (c) => backupRoutes.restore(c))
    // サムネイルは raw の PNG (最大 2 MiB) を受けるので、64 KiB で読み切る bodyGuard より前に登録する
    .put("/api/shared-contents/:id/thumbnail", appDataMutation, (c) => sharedContentRoutes.putThumbnail(c))
    // Realtime の offer SDP も上流へそのまま渡すため、text 化する bodyGuard より前に登録する
    .post("/api/voice-input/session", sameOriginOnly, (c) => voiceInputRoutes.session(c));
  return withRawBody;
}

/** 2. 本文を読み切る `bodyGuard` と、スペースを解決する `spaceContextGuard` */
function useBodyGuards<E extends Env, S extends Schema>(app: Hono<E, S>, routes: BffRoutes) {
  const { spaceContext } = routes;
  return app.use("/api/*", bodyGuard).use("/api/*", spaceContext);
}

/** 3. 通常のルート (ドメイン別)。ここまでで本文とスペースは解決済み */
function registerDomainRoutes<E extends Env, S extends Schema>(app: Hono<E, S>, routes: BffRoutes) {
  const {
    appData,
    appDataMutation,
    sameOriginOnly,
    tunnelNoStore,
    spaces,
    spaceDelete,
    healthRoutes,
    runtimeRoutes,
    fileRoutes,
    catalogRoutes,
    promptRoutes,
    skillFileRoutes,
    skillSourceRoutes,
    backupRoutes,
    conversationRoutes,
    sessionRoutes,
    notificationRoutes,
    archiveRoutes,
    modelSettingsRoutes,
    contentSettingsRoutes,
    cloudflareSettingsRoutes,
    sourceIconRoutes,
    sharedContentRoutes,
    sharedContentExclusionsRoutes,
    webSearchSettingsRoutes,
    voiceInputRoutes,
    githubSettingsRoutes,
    githubPublishRoutes,
    titleSummaryRoutes,
    gitSettingsRoutes,
    secretRoutes,
    serveRoutes,
  } = routes;
  const routed = app
    .get("/api/spaces", appData, (c) => c.json({ spaces: spaces.list() }))
    .post("/api/spaces", appDataMutation, jsonBodyValidator(CreateSpaceBodySchema, requestBodyValidationHook), (c) =>
      c.json({ space: spaces.create(c.req.valid("json").name) }, 201),
    )
    // 並べ替え。応答は正規化後の一覧で、これが以後の GET と一致する (docs/api.md#スペース)
    .patch("/api/spaces/order", appData, jsonBodyValidator(ReorderSpacesBodySchema, requestBodyValidationHook), (c) =>
      c.json({ spaces: spaces.reorder(c.req.valid("json").ids) }),
    )
    // 追加スペースの改名。表示名だけを変え、id・並び・会話の所属は変えない (docs/api.md#スペース)。
    // Hono は登録順に照合するため、`order` を id として拾わないよう `PATCH /api/spaces/order` より後ろに置く
    .patch(
      "/api/spaces/:id",
      appDataMutation,
      jsonBodyValidator(RenameSpaceBodySchema, requestBodyValidationHook),
      (c) => c.json({ space: spaces.rename(c.req.param("id"), c.req.valid("json").name) }),
    )
    // 追加スペースの削除。会話・履歴・作業フォルダ・cwd キーの行まで消す (docs/api.md#スペース)
    .delete("/api/spaces/:id", appDataMutation, async (c) => {
      await spaceDelete.remove(c.req.param("id"));
      return c.json({ ok: true });
    })
    .get("/api/health", healthRoutes.health)
    .get("/api/runtime/models", runtimeRoutes.models)
    .get("/api/runtime/environment", runtimeRoutes.environment)
    .get("/api/runtime/in-use", appData, runtimeRoutes.inUse)
    .get("/api/files", fileRoutes.list)
    // ファイル名の再帰検索 (中身は読まない)。path と q はクエリで受ける
    .get("/api/files/find", fileRoutes.find)
    // 存在確認 (本文を取得しない)。一覧と同じ root 相対の path を受ける
    .get("/api/files/stat", fileRoutes.stat)
    // 一覧と同じ root 相対の path を受ける (repo の外は 200 + branch: null)
    .get("/api/files/git", fileRoutes.git)
    // 一覧と同じパスに DELETE を重ねる (パスはクエリで受ける)
    .delete("/api/files", fileRoutes.remove)
    // パスは本文で受ける (改名先の名前をクエリに載せない)
    .post("/api/files/rename", jsonBodyValidator(RenameFileBodySchema, requestBodyValidationHook), (c) =>
      fileRoutes.rename(c, c.req.valid("json")),
    )
    .get("/api/files/preview", fileRoutes.preview)
    // `:path{.+}` はルート配下のパスを 1 セグメントで受ける (wildcard `*` は Hono 4 で param として取れない)
    .get("/api/files/html/:path{.+}", fileRoutes.html)
    .get("/api/files/raw", fileRoutes.raw)
    .get("/api/files/download", fileRoutes.download)
    // `download` の下に置く静的パス。`download` 自身と衝突しない
    .get("/api/files/download/check", fileRoutes.downloadCheck)
    .get("/api/agents", appData, catalogRoutes.snapshot)
    .post("/api/agents", appData, jsonBodyValidator(CreateAgentBodySchema, requestBodyValidationHook), (c) =>
      catalogRoutes.createAgent(c, c.req.valid("json")),
    )
    // 静的セグメントは /api/agents/:id より前に置く (後ろだと Hono が `order` / `icons` を id として拾う)
    .patch("/api/agents/order", appData, jsonBodyValidator(ReorderAgentsBodySchema, requestBodyValidationHook), (c) =>
      catalogRoutes.reorderAgents(c, c.req.valid("json")),
    )
    .post(
      "/api/agents/icons",
      appDataMutation,
      jsonBodyValidator(CreateUploadedAgentIconBodySchema, requestBodyValidationHook),
      (c) => catalogRoutes.createUploadedIcon(c, c.req.valid("json")),
    )
    .delete("/api/agents/icons/:id", appDataMutation, catalogRoutes.removeUploadedIcon)
    .get("/api/source-icons/:id", appData, sourceIconRoutes.get)
    .put(
      "/api/source-icons/:id",
      appDataMutation,
      jsonBodyValidator(PutSourceIconBodySchema, requestBodyValidationHook),
      (c) => sourceIconRoutes.put(c, c.req.valid("json")),
    )
    .delete("/api/source-icons/:id", appDataMutation, sourceIconRoutes.remove)
    .patch("/api/agents/:id", appData, jsonBodyValidator(UpdateAgentBodySchema, requestBodyValidationHook), (c) =>
      catalogRoutes.updateAgent(c, c.req.valid("json")),
    )
    .put("/api/agents/:id", appData, jsonBodyValidator(UpdateAgentBodySchema, requestBodyValidationHook), (c) =>
      catalogRoutes.updateAgent(c, c.req.valid("json")),
    )
    .delete("/api/agents/:id", appData, catalogRoutes.removeAgent)
    // 定型プロンプトのマスタ。種別 (組み込み / 自作) と ID はサーバーが決め、使用中の削除は 409
    .get("/api/prompts", appData, promptRoutes.list)
    .post("/api/prompts", appDataMutation, jsonBodyValidator(CreatePromptBodySchema, requestBodyValidationHook), (c) =>
      promptRoutes.create(c, c.req.valid("json")),
    )
    // 静的セグメントは /api/prompts/:id より前に置く (後ろだと Hono が `order` を id として拾う)
    .patch(
      "/api/prompts/order",
      appDataMutation,
      jsonBodyValidator(ReorderPromptsBodySchema, requestBodyValidationHook),
      (c) => promptRoutes.reorder(c, c.req.valid("json")),
    )
    .get("/api/prompts/:id", appData, promptRoutes.get)
    .patch(
      "/api/prompts/:id",
      appDataMutation,
      jsonBodyValidator(UpdatePromptBodySchema, requestBodyValidationHook),
      (c) => promptRoutes.update(c, c.req.valid("json")),
    )
    .put(
      "/api/prompts/:id",
      appDataMutation,
      jsonBodyValidator(UpdatePromptBodySchema, requestBodyValidationHook),
      (c) => promptRoutes.update(c, c.req.valid("json")),
    )
    .delete("/api/prompts/:id", appDataMutation, promptRoutes.remove)
    // スキルの一覧・編集はファイル (`.agents/skills`) だけを対象にする。旧 `/api/skills` と
    // `/api/skills/:id` の DB カタログ CRUD は置かず、新しい API へも転送しない (404)
    .get("/api/skills/files", catalogRoutes.listFileSkills)
    .get("/api/skills/files/export", skillFileRoutes.export)
    .get("/api/skills/files/export/check", skillFileRoutes.exportCheck)
    .get("/api/skills/files/detail", skillFileRoutes.detail)
    .get("/api/skills/files/delete-preview", skillFileRoutes.deletePreview)
    .delete("/api/skills/files", skillFileRoutes.remove)
    .post("/api/skills/files", jsonBodyValidator(CreateFileSkillBodySchema, requestBodyValidationHook), (c) =>
      skillFileRoutes.create(c, c.req.valid("json")),
    )
    .patch("/api/skills/files", jsonBodyValidator(SaveFileSkillBodySchema, requestBodyValidationHook), (c) =>
      skillFileRoutes.save(c, c.req.valid("json")),
    )
    .get("/api/skills/sources", skillSourceRoutes.list)
    .post(
      "/api/skills/sources/preview",
      jsonBodyValidator(PreviewSkillSourceBodySchema, requestBodyValidationHook),
      (c) => skillSourceRoutes.preview(c, c.req.valid("json")),
    )
    .post("/api/skills/sources/apply", jsonBodyValidator(ApplySkillSourceBodySchema, requestBodyValidationHook), (c) =>
      skillSourceRoutes.apply(c, c.req.valid("json")),
    )
    .delete("/api/skills/sources", skillSourceRoutes.remove)
    // セッション未確定 (新規チャット) の一覧
    .get("/api/skills/session", appData, sessionRoutes.previewSkills)
    // 定義だけの持ち出し / 復元 / 全削除。restore (raw body) は上の bodyGuard より前に登録してある
    .get("/api/backup/export/check", appData, backupRoutes.exportCheck)
    .get("/api/backup/export", appData, backupRoutes.exportZip)
    .post("/api/backup/reset", appDataMutation, backupRoutes.reset)
    // 会話データの一方向エクスポート (一括 / 単一)。ZIP は排他を保持したまま流す (docs/conversations-data.md)
    .get("/api/conversations/export/check", appData, conversationRoutes.exportCheck)
    .get("/api/conversations/export", appData, conversationRoutes.exportZip)
    // 全削除。変更系なので同一オリジンのみ (export / check は読み取り)。503 の `not_stored` はルート側が返す
    .get("/api/conversations/reset/check", appData, conversationRoutes.resetCheck)
    .post(
      "/api/conversations/reset",
      appDataMutation,
      sameOriginOnly,
      jsonBodyValidator(ConversationResetBodySchema, requestBodyValidationHook),
      (c) => conversationRoutes.reset(c, c.req.valid("json")),
    )
    .get("/api/sessions/:id/export/check", appData, conversationRoutes.sessionExportCheck)
    .get("/api/sessions/:id/export", appData, conversationRoutes.sessionExportZip)
    .get("/api/sessions", appData, sessionRoutes.list)
    .post("/api/sessions", appData, jsonBodyValidator(CreateSessionBodySchema, requestBodyValidationHook), (c) =>
      sessionRoutes.create(c, c.req.valid("json")),
    )
    .patch(
      "/api/sessions/:id/settings",
      appData,
      zValidator("json", UpdateSessionSettingsBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "Invalid session settings" }, 400),
      ),
      (c) => sessionRoutes.updateSettings(c, c.req.valid("json")),
    )
    // エージェントの交代。文脈が空のときだけ受け付け、履歴とモデル / Effort は変えない
    .patch(
      "/api/sessions/:id/agent",
      appData,
      zValidator("json", UpdateSessionAgentBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "agentId is required" }, 400),
      ),
      (c) => sessionRoutes.updateAgent(c, c.req.valid("json")),
    )
    // 通知トグルは専用経路。model / thinkingLevel の設定変更と違い、busy でも切り替えられる
    .patch(
      "/api/sessions/:id/notify",
      appData,
      zValidator("json", UpdateSessionNotifyBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "notify is required" }, 400),
      ),
      (c) => sessionRoutes.updateNotify(c, c.req.valid("json")),
    )
    // 通信モードも実行中に切り替えられる (次の exec から効く)
    .patch(
      "/api/sessions/:id/network-approval",
      appData,
      zValidator("json", UpdateSessionNetworkApprovalBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "networkApproval must be ask or auto" }, 400),
      ),
      (c) => sessionRoutes.updateNetworkApproval(c, c.req.valid("json")),
    )
    // 「GitHub 連携」。オフにすると承認待ちも無効になる
    .patch(
      "/api/sessions/:id/github-publish",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(UpdateSessionGithubPublishBodySchema, requestBodyValidationHook),
      (c) => githubPublishRoutes.setEnabled(c, c.req.valid("json")),
    )
    .get("/api/sessions/:id/github-approvals/:toolCallId/diff/:publicationId", appData, githubPublishRoutes.diff)
    // 回答 API とは分け、待機中の候補の ID を受ける。承認には PIN も要る
    .post(
      "/api/sessions/:id/github-approvals/:toolCallId/approve",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(ApproveGithubPullRequestBodySchema, requestBodyValidationHook),
      (c) => githubPublishRoutes.approve(c, c.req.valid("json")),
    )
    .post(
      "/api/sessions/:id/github-approvals/:toolCallId/decline",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(DeclineGithubPullRequestBodySchema, requestBodyValidationHook),
      (c) => githubPublishRoutes.decline(c, c.req.valid("json")),
    )
    .post(
      "/api/sessions/:id/github-publications/:publicationId/pull-request",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(GithubPinBodySchema, requestBodyValidationHook),
      (c) => githubPublishRoutes.retry(c, c.req.valid("json")),
    )
    .get("/api/github/repositories", appData, githubPublishRoutes.repositories)
    .get("/api/github/publications/:publicationId", appData, githubPublishRoutes.state)
    .post("/api/github/publications/:publicationId/check", sameOriginOnly, appData, githubPublishRoutes.check)
    .get("/api/github/comment-posts/:publicationId", appData, githubPublishRoutes.commentState)
    .post("/api/github/comment-posts/:publicationId/check", sameOriginOnly, appData, githubPublishRoutes.checkComments)
    .get("/api/github/review-posts/:publicationId", appData, githubPublishRoutes.reviewState)
    .post("/api/github/review-posts/:publicationId/check", sameOriginOnly, appData, githubPublishRoutes.checkReview)
    .get("/api/github/issue-posts/:publicationId", appData, githubPublishRoutes.issueState)
    .post("/api/github/issue-posts/:publicationId/check", sameOriginOnly, appData, githubPublishRoutes.checkIssue)
    // ピン留めは SDK に触れないため、実行中・未ロードでも meta.json だけを更新できる
    .patch(
      "/api/sessions/:id/pin",
      appData,
      zValidator("json", UpdateSessionPinnedBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "pinned is required" }, 400),
      ),
      (c) => sessionRoutes.updatePinned(c, c.req.valid("json")),
    )
    // タイトルの変更も通知と同じ専用経路 (SDK に触らないため、実行中でも変えられる)
    .patch(
      "/api/sessions/:id/title",
      appData,
      zValidator("json", UpdateSessionTitleBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "title is required" }, 400),
      ),
      (c) => sessionRoutes.updateTitle(c, c.req.valid("json")),
    )
    // 会話メニューからの再要約。設定の保存済みモデル / Effort で 1 回生成し、現在のタイトルと試行を返す
    .post("/api/sessions/:id/title/summarize", appDataMutation, (c) => sessionRoutes.summarizeTitle(c))
    // 会話履歴のクリア。同じ URL のまま履歴だけを破棄し、作業フォルダ / 添付 / HANDOFF.md は残す
    .post(
      "/api/sessions/:id/history/clear",
      appDataMutation,
      zValidator("json", ClearSessionHistoryBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "historyGeneration is required" }, 400),
      ),
      (c) => sessionRoutes.clearHistory(c, c.req.valid("json")),
    )
    // セッションの引っ越し。履歴は破棄され、作業フォルダ / 添付 / cwd キーの行が移動先へ移る
    .post(
      "/api/sessions/:id/move",
      appDataMutation,
      zValidator("json", MoveSessionBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "spaceId is required" }, 400),
      ),
      (c) => sessionRoutes.move(c, c.req.valid("json")),
    )
    // 会話の分岐。親の末尾までのコンテキストを複製し、独立した子の会話を 201 で返す
    .post(
      "/api/sessions/:id/fork",
      appDataMutation,
      jsonBodyValidator(ForkSessionBodySchema, requestBodyValidationHook),
      (c) => sessionRoutes.fork(c, c.req.valid("json")),
    )
    .get("/api/sessions/:id", appData, sessionRoutes.get)
    // 全履歴のカーソルページ。`:id` より深いパスのため順序に依存しないが、:id の近くに置く
    .get("/api/sessions/:id/history", appData, sessionRoutes.history)
    .get("/api/sessions/:id/analytics", appData, sessionRoutes.analytics)
    .get("/api/sessions/:id/context", appData, sessionRoutes.contextBreakdown)
    // 切り分け用のダンプ。SDK に触れず、mask 済みのイベントと状態の要約を返す
    .get("/api/sessions/:id/diagnostics", appData, sessionRoutes.diagnostics)
    // 生ログ (session.jsonl。mask 前) のダウンロード。履歴を持たない会話は 404
    .get("/api/sessions/:id/raw", appData, sessionRoutes.rawLog)
    .delete("/api/sessions/:id", sessionRoutes.remove)
    .post("/api/sessions/:id/stop", sessionRoutes.stop)
    // body 無し。手動 compaction は完了まで待って `{ sessionId, status }` を返す
    .post("/api/sessions/:id/compact", sessionRoutes.compact)
    // 履歴を残したまま、境界より前をモデルへ渡さなくする。確認した時点の末尾を照合する
    .post(
      "/api/sessions/:id/context/reset",
      jsonBodyValidator(ResetSessionContextBodySchema, requestBodyValidationHook),
      (c) => sessionRoutes.resetContext(c, c.req.valid("json")),
    )
    .get("/api/sessions/:id/skills", sessionRoutes.skills)
    .post(
      "/api/sessions/:id/messages",
      appData,
      zValidator("json", PostMessageBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "text is required" }, 400),
      ),
      (c) => sessionRoutes.postMessage(c, c.req.valid("json")),
    )
    // ask_user の回答。body は質問ごとの回答の配列で、省略された質問があれば 400 になる
    .post(
      "/api/sessions/:id/questions/:toolCallId/answer",
      appData,
      zValidator("json", AnswerQuestionBodySchema, requestBodyValidationHook),
      (c) => sessionRoutes.answerQuestion(c, c.req.valid("json")),
    )
    // 拒否済みの承認カードからの許可。回答待ちは settle 済みなので、回答 API ではなく専用の操作で受ける
    .post(
      "/api/sessions/:id/network-access/approve",
      appData,
      zValidator("json", ApproveNetworkAccessBodySchema, (result, c) =>
        result.success ? undefined : c.json({ error: "host is required" }, 400),
      ),
      (c) => sessionRoutes.approveNetworkAccess(c, c.req.valid("json")),
    )
    // 待機キューからの 1 件だけの取り消し (実行は止めず、本文は未送信として残す)
    .delete("/api/sessions/:id/queue/:sendId", appData, sessionRoutes.cancelQueued)
    // 未送信メッセージの破棄 (再送は POST /messages の resendSendId)
    .delete("/api/sessions/:id/unsent/:sendId", appData, sessionRoutes.discardUnsent)
    .get("/api/sessions/:id/events", appData, sessionRoutes.events)
    .get("/api/serve/status", appData, serveRoutes.status)
    .get("/api/serve/runtime/status", appData, serveRoutes.runtimeStatus)
    // デバッグ枠は公開枠とは別の取得にし、失敗しても公開カードを壊さない (一覧は軽い走査だけで組む)
    .get("/api/serve/debug/status", appData, serveRoutes.debugStatus)
    .post(
      "/api/serve/debug/stop",
      appDataMutation,
      jsonBodyValidator(RuntimeDebugServeStopBodySchema, requestBodyValidationHook),
      (c) => serveRoutes.debugStop(c, c.req.valid("json")),
    )
    .post(
      "/api/serve/runtime/stop",
      appDataMutation,
      jsonBodyValidator(RuntimeServeStopBodySchema, requestBodyValidationHook),
      (c) => serveRoutes.runtimeStop(c, c.req.valid("json")),
    )
    // 実行状況からの起動。閲覧中の会話に依存せず、別スペースの会話も起動できる (全体管理の面)
    .post(
      "/api/serve/runtime/start",
      appDataMutation,
      jsonBodyValidator(RuntimeServeStartBodySchema, requestBodyValidationHook),
      (c) => serveRoutes.runtimeStart(c, c.req.valid("json")),
    )
    .post(
      "/api/serve/start",
      // 起動は実績を書き換える変更系なので、503 では何も保存していないことを state でも示す
      appDataMutation,
      jsonBodyValidator(ServeStartBodySchema, requestBodyValidationHook),
      (c) => serveRoutes.start(c, c.req.valid("json")),
    )
    .post("/api/serve/stop", appDataMutation, jsonBodyValidator(ServeStopBodySchema, requestBodyValidationHook), (c) =>
      serveRoutes.stop(c, c.req.valid("json")),
    )
    // 一時共有は BFF のメモリだけを持つ。GET は平文 HTTP の LAN 配備でも読めるようガードを掛けない
    .get("/api/serve/tunnel", tunnelNoStore, serveRoutes.tunnelStatus)
    .post(
      "/api/serve/tunnel/start",
      tunnelNoStore,
      sameOriginOnly,
      jsonBodyValidator(ServeTunnelStartBodySchema, requestBodyValidationHook),
      (c) => serveRoutes.tunnelStart(c, c.req.valid("json")),
    )
    .post("/api/serve/tunnel/stop", tunnelNoStore, sameOriginOnly, (c) => serveRoutes.tunnelStop(c))
    .get("/api/secrets", appData, secretRoutes.list)
    .post(
      "/api/secrets",
      // 登録は行を増やす変更系なので、503 では何も保存していないことを state でも示す
      appDataMutation,
      jsonBodyValidator(CreateSecretBodySchema, requestBodyValidationHook),
      (c) => secretRoutes.create(c, c.req.valid("json")),
    )
    // 静的セグメントは /api/secrets/:secretId より前に置く
    .patch(
      "/api/secrets/order",
      appDataMutation,
      jsonBodyValidator(ReorderSecretsBodySchema, requestBodyValidationHook),
      (c) => secretRoutes.reorder(c, c.req.valid("json")),
    )
    .get("/api/secrets/:secretId", appData, secretRoutes.detail)
    .put(
      "/api/secrets/:secretId",
      appDataMutation,
      jsonBodyValidator(UpdateSecretBodySchema, requestBodyValidationHook),
      (c) => secretRoutes.update(c, c.req.valid("json")),
    )
    .delete("/api/secrets/:secretId", appDataMutation, secretRoutes.remove)
    .get("/api/notifications", appData, notificationRoutes.get)
    .put(
      "/api/notifications",
      appData,
      jsonBodyValidator(UpdateNotificationsBodySchema, requestBodyValidationHook),
      (c) => notificationRoutes.update(c, c.req.valid("json")),
    )
    .post("/api/notifications/test", appData, notificationRoutes.test)
    .post("/api/notifications/push/key", appData, notificationRoutes.ensurePushKey)
    .put(
      "/api/notifications/push/subscription",
      appData,
      jsonBodyValidator(PushSubscriptionBodySchema, requestBodyValidationHook),
      (c) => notificationRoutes.subscribePush(c, c.req.valid("json")),
    )
    .delete(
      "/api/notifications/push/subscription",
      appData,
      jsonBodyValidator(PushDeviceBodySchema, requestBodyValidationHook),
      (c) => notificationRoutes.unsubscribePush(c, c.req.valid("json")),
    )
    .post(
      "/api/notifications/push/test",
      appData,
      jsonBodyValidator(PushDeviceBodySchema, requestBodyValidationHook),
      (c) => notificationRoutes.testPush(c, c.req.valid("json")),
    )
    .post(
      "/api/notifications/push/viewing",
      appData,
      jsonBodyValidator(PushViewingBodySchema, requestBodyValidationHook),
      (c) => notificationRoutes.setPushViewing(c, c.req.valid("json")),
    )
    .get("/api/settings/archive", appData, archiveRoutes.get)
    .put(
      "/api/settings/archive",
      appData,
      jsonBodyValidator(UpdateArchiveSettingsBodySchema, requestBodyValidationHook),
      (c) => archiveRoutes.update(c, c.req.valid("json")),
    )
    .delete("/api/settings/archive", appData, archiveRoutes.reset)
    // 共有の除外名。アーカイブの設定とは別の行・別の既定を持つ (docs/static-sharing-design.md#公開の除外)
    .get("/api/settings/shared-content-exclusions", appData, sharedContentExclusionsRoutes.get)
    .put(
      "/api/settings/shared-content-exclusions",
      appData,
      jsonBodyValidator(UpdateSharedContentExclusionsBodySchema, requestBodyValidationHook),
      (c) => sharedContentExclusionsRoutes.update(c, c.req.valid("json")),
    )
    .delete("/api/settings/shared-content-exclusions", appData, sharedContentExclusionsRoutes.reset)
    .get("/api/settings/models", appData, modelSettingsRoutes.list)
    .put(
      "/api/settings/models/allowed",
      appDataMutation,
      jsonBodyValidator(UpdateModelAvailabilityBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.putAllowed(c, c.req.valid("json")),
    )
    // pi.dev への外向き通信だけで DB に触れないため appData のゲートは通さず、
    // `:provider` より先に置いて静的パスがパラメータへ食われないようにする
    .post("/api/settings/models/catalog/refresh", modelSettingsRoutes.catalogRefresh)
    // appDataMutation を通さず、DB 確定前の失敗はハンドラが 503 `state: "not_stored"` で返す (DB を先に確定する)。
    // `models/:provider/...` と同階層だと既存 provider の API と衝突するため別名前空間に置く
    .post(
      "/api/settings/custom-providers",
      jsonBodyValidator(CreateCustomProviderBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.createCustomProvider(c, c.req.valid("json")),
    )
    // 状態を変えないため state を持たず、接続できない場合も 200 の分類で返す
    .post(
      "/api/settings/custom-providers/probe",
      jsonBodyValidator(CustomProviderProbeBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.probeCustomProvider(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/custom-providers/:provider",
      jsonBodyValidator(UpdateCustomProviderBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.updateCustomProvider(c, c.req.valid("json")),
    )
    .delete("/api/settings/custom-providers/:provider", modelSettingsRoutes.deleteCustomProvider)
    .put(
      "/api/settings/models/:provider/key",
      appDataMutation,
      jsonBodyValidator(UpdateProviderKeyBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.putKey(c, c.req.valid("json").apiKey),
    )
    .delete("/api/settings/models/:provider/key", appDataMutation, modelSettingsRoutes.deleteKey)
    .put(
      "/api/settings/models/:provider/memo",
      appDataMutation,
      jsonBodyValidator(UpdateProviderMemoBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.putMemo(c, c.req.valid("json").memo),
    )
    .post("/api/settings/models/:provider/resync", appDataMutation, modelSettingsRoutes.resync)
    // OAuth サインイン。アプリ DB を触らない (auth.json だけ) ため appData のゲートは通さない
    .post("/api/settings/models/:provider/login", modelSettingsRoutes.startOAuthLogin)
    .post(
      "/api/settings/models/:provider/login/code",
      jsonBodyValidator(SubmitOAuthLoginCodeBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.submitOAuthLoginCode(c, c.req.valid("json").code),
    )
    .post(
      "/api/settings/models/:provider/login/select",
      jsonBodyValidator(SubmitOAuthLoginSelectBodySchema, requestBodyValidationHook),
      (c) => modelSettingsRoutes.submitOAuthLoginSelection(c, c.req.valid("json").id),
    )
    .delete("/api/settings/models/:provider/login", modelSettingsRoutes.cancelOAuthLogin)
    .post("/api/settings/models/:provider/logout", modelSettingsRoutes.logoutOAuth)
    .get("/api/settings/content", appData, contentSettingsRoutes.list)
    .put(
      "/api/settings/content",
      appDataMutation,
      jsonBodyValidator(UpdateContentEnabledBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putEnabled(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/content/image",
      appDataMutation,
      jsonBodyValidator(UpdateContentImageBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putSelection(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/content/image/provider",
      appDataMutation,
      jsonBodyValidator(UpdateContentImageProviderBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putImageProvider(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/content/key",
      appDataMutation,
      jsonBodyValidator(UpdateContentKeyBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putKey(c, c.req.valid("json").apiKey),
    )
    .put(
      "/api/settings/content/speech",
      appDataMutation,
      jsonBodyValidator(UpdateContentSpeechBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putSpeechSelection(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/content/cost-url",
      appDataMutation,
      jsonBodyValidator(UpdateContentCostBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.putCost(c, c.req.valid("json")),
    )
    .delete("/api/settings/content/key", appDataMutation, contentSettingsRoutes.deleteKey)
    // 試行ジョブ。設定を変えないため appDataMutation は使わない（state: "not_stored" を返さない）
    .delete("/api/settings/content/trials", appData, contentSettingsRoutes.removeAllTrials)
    .get("/api/settings/content/trials", appData, contentSettingsRoutes.listTrials)
    .post(
      "/api/settings/content/trials",
      appData,
      jsonBodyValidator(CreateContentTrialBodySchema, requestBodyValidationHook),
      (c) => contentSettingsRoutes.startTrial(c, c.req.valid("json")),
    )
    .get("/api/settings/content/trials/:id", appData, contentSettingsRoutes.getTrial)
    // 保存済みの成果物は trial id だけで引く（パスを受け取らない）。ダウンロードも同じルート
    .get("/api/settings/content/trials/:id/raw", appData, contentSettingsRoutes.rawTrial)
    .post("/api/settings/content/trials/:id/cancel", appData, contentSettingsRoutes.cancelTrial)
    .delete("/api/settings/content/trials/:id", appData, contentSettingsRoutes.removeTrial)
    .get("/api/settings/cloudflare", appData, cloudflareSettingsRoutes.get)
    .put(
      "/api/settings/cloudflare",
      appDataMutation,
      jsonBodyValidator(UpdateCloudflareSettingsBodySchema, requestBodyValidationHook),
      (c) => cloudflareSettingsRoutes.update(c, c.req.valid("json")),
    )
    .delete("/api/settings/cloudflare", appDataMutation, cloudflareSettingsRoutes.remove)
    // 接続確認は何も保存しないため appDataMutation を使わない (state: "not_stored" を返さない)
    .post("/api/settings/cloudflare/check", appData, cloudflareSettingsRoutes.check)
    // プレビューは何も保存しないため appDataMutation を使わない (state: "not_stored" を返さない)
    .post(
      "/api/shared-contents/preview",
      appData,
      jsonBodyValidator(PreviewSharedContentBodySchema, requestBodyValidationHook),
      (c) => sharedContentRoutes.preview(c, c.req.valid("json")),
    )
    .get("/api/shared-contents", appData, sharedContentRoutes.list)
    .post(
      "/api/shared-contents",
      appDataMutation,
      jsonBodyValidator(
        CreateSharedContentBodySchema,
        (result, c) =>
          result.success ? undefined : c.json({ error: "Invalid request body", state: "not_stored" as const }, 400),
        {
          invalidJson: (c) => c.json({ error: "Request body must be valid JSON", state: "not_stored" as const }, 400),
        },
      ),
      (c) => sharedContentRoutes.create(c, c.req.valid("json")),
    )
    .get("/api/shared-contents/:id", appData, sharedContentRoutes.detail)
    // 表示名だけの変更。行を保存するので、本文の検証失敗は state: "not_stored" を付ける
    .patch(
      "/api/shared-contents/:id",
      appDataMutation,
      jsonBodyValidator(
        RenameSharedContentBodySchema,
        (result, c) =>
          result.success ? undefined : c.json({ error: "Invalid request body", state: "not_stored" as const }, 400),
        {
          invalidJson: (c) => c.json({ error: "Request body must be valid JSON", state: "not_stored" as const }, 400),
        },
      ),
      (c) => sharedContentRoutes.rename(c, c.req.valid("json")),
    )
    // 本文なしは {} として読まれ、保存済みの追加除外を維持する
    .post(
      "/api/shared-contents/:id/publish",
      appDataMutation,
      jsonBodyValidator(
        PublishSharedContentBodySchema,
        (result, c) =>
          result.success ? undefined : c.json({ error: "Invalid request body", state: "not_stored" as const }, 400),
        {
          invalidJson: (c) => c.json({ error: "Request body must be valid JSON", state: "not_stored" as const }, 400),
        },
      ),
      (c) => sharedContentRoutes.publish(c, c.req.valid("json")),
    )
    .post("/api/shared-contents/:id/stop", appDataMutation, sharedContentRoutes.stop)
    .post("/api/shared-contents/:id/resume", appDataMutation, sharedContentRoutes.resume)
    .delete("/api/shared-contents/:id", appDataMutation, sharedContentRoutes.remove)
    .get("/api/shared-contents/:id/thumbnail", appData, sharedContentRoutes.thumbnail)
    // 撮影は何も保存しないため appDataMutation を使わない (state: "not_stored" を返さない)
    .post("/api/shared-contents/:id/thumbnail/capture", appData, sharedContentRoutes.captureThumbnail)
    .delete("/api/shared-contents/:id/thumbnail", appDataMutation, sharedContentRoutes.removeThumbnail)
    .post("/api/settings/content/catalog/refresh", appData, (c) => contentSettingsRoutes.refreshCatalog(c))
    .get("/api/settings/web-search", appData, webSearchSettingsRoutes.list)
    .put(
      "/api/settings/web-search",
      appDataMutation,
      jsonBodyValidator(UpdateWebSearchBodySchema, requestBodyValidationHook),
      (c) => webSearchSettingsRoutes.putEnabled(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/web-search/provider",
      appDataMutation,
      jsonBodyValidator(UpdateWebSearchProviderBodySchema, requestBodyValidationHook),
      (c) => webSearchSettingsRoutes.putProvider(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/web-search/providers/:provider/key",
      appDataMutation,
      jsonBodyValidator(UpdateWebSearchKeyBodySchema, requestBodyValidationHook),
      // キー値はマスカー登録のあるサービス側でだけ扱い、パス / クエリへは出さない
      (c) => webSearchSettingsRoutes.putKey(c, c.req.param("provider"), c.req.valid("json").apiKey),
    )
    .delete("/api/settings/web-search/providers/:provider/key", appDataMutation, (c) =>
      webSearchSettingsRoutes.deleteKey(c, c.req.param("provider")),
    )
    .post(
      "/api/settings/web-search/test",
      appData,
      jsonBodyValidator(WebSearchTestBodySchema, requestBodyValidationHook),
      // クエリは自由文なので、ログや履歴に残る URL ではなく本文で受け取る
      (c) => webSearchSettingsRoutes.test(c, c.req.valid("json")),
    )
    .get("/api/settings/voice-input", appData, voiceInputRoutes.list)
    .put(
      "/api/settings/voice-input/key",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(UpdateVoiceInputKeyBodySchema, requestBodyValidationHook),
      // キー値はマスカー登録のあるサービス側でだけ扱い、パス / クエリへは出さない
      (c) => voiceInputRoutes.putKey(c, c.req.valid("json").apiKey),
    )
    .delete("/api/settings/voice-input/key", sameOriginOnly, appDataMutation, voiceInputRoutes.deleteKey)
    .post("/api/settings/voice-input/test", sameOriginOnly, appData, voiceInputRoutes.test)
    .get("/api/settings/github", appData, githubSettingsRoutes.get)
    .put(
      "/api/settings/github/pin",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(SetGithubPinBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.setPin(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/github/app",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(PutGithubAppBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.putApp(c, c.req.valid("json")),
    )
    .post(
      "/api/settings/github/app/delete",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(GithubPinBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.deleteApp(c, c.req.valid("json")),
    )
    .post(
      "/api/settings/github/manifest",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(GithubPinBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.startManifest(c, c.req.valid("json")),
    )
    .post(
      "/api/settings/github/manifest/complete",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(CompleteGithubManifestBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.completeManifest(c, c.req.valid("json")),
    )
    .put(
      "/api/settings/github/publish",
      sameOriginOnly,
      appDataMutation,
      jsonBodyValidator(PutGithubPublishBodySchema, requestBodyValidationHook),
      (c) => githubSettingsRoutes.setPublishEnabled(c, c.req.valid("json")),
    )
    .post("/api/settings/github/check", sameOriginOnly, appData, githubSettingsRoutes.check)
    .get("/api/settings/git", appData, gitSettingsRoutes.list)
    .put(
      "/api/settings/git",
      sameOriginOnly,
      jsonBodyValidator(UpdateGitSettingsBodySchema, requestBodyValidationHook),
      (c) => gitSettingsRoutes.put(c, c.req.valid("json")),
    )
    .delete("/api/settings/git", sameOriginOnly, (c) => gitSettingsRoutes.clear(c))
    .get("/api/settings/session-title", appData, titleSummaryRoutes.list)
    .post("/api/settings/session-title/test", appData, titleSummaryRoutes.test)
    .put(
      "/api/settings/session-title",
      appDataMutation,
      jsonBodyValidator(UpdateTitleSummaryBodySchema, requestBodyValidationHook),
      (c) => titleSummaryRoutes.put(c, c.req.valid("json")),
    );
  return routed;
}

/** 4. 未マッチの GET を拾う catch-all と 404 / エラー応答。最後に置く */
function registerFallbacks<E extends Env, S extends Schema>(app: Hono<E, S>, routes: BffRoutes) {
  const { clientDistDir, filePreviewPort, filePreviewOrigin } = routes;
  const finished = app
    // Hono は登録順にマッチするため、未マッチの GET を拾う catch-all は最後に置く。
    .get("*", serveClientAssets(clientDistDir, filePreviewPort, filePreviewOrigin))
    .notFound((c) => c.json({ error: "Not found" }, 404))
    .onError((error, c) => {
      // hono validator の JSON パース失敗 (HTTPException 400) は契約の文言に寄せる
      if (error instanceof HTTPException && error.status === 400) {
        return c.json({ error: "Request body must be valid JSON" }, 400);
      }
      const path = c.req.path;
      if (
        statusCodeOf(error) === 503 &&
        ["POST", "PUT", "DELETE"].includes(c.req.method) &&
        (path === "/api/spaces" ||
          path.startsWith("/api/secrets") ||
          path.startsWith("/api/prompts") ||
          path.startsWith("/api/backup") ||
          ["/api/serve/start", "/api/serve/stop"].includes(path))
      ) {
        return c.json({ error: messageFor(error), state: "not_stored" as const }, 503);
      }
      return c.json({ error: messageFor(error) }, (statusCodeOf(error) ?? 500) as ContentfulStatusCode);
    });
  return finished;
}

/**
 * ルートのハンドラとガードを組む。フェーズ関数はここで作った一式を受け取るだけにして、
 * 登録順 (ガード → raw 本文 → bodyGuard → 通常 → catch-all) を `createBffApp` に集める。
 */
function createBffRoutes(context: Awaited<ReturnType<typeof createBffContext>>, opts: CreateBffAppOptions) {
  const {
    clientDistDir = DEFAULT_CLIENT_DIST_DIR,
    filePreviewPort = DEFAULT_FILE_PREVIEW_PORT,
    previewPort = DEFAULT_PREVIEW_PORT,
    appOrigin,
    filePreviewOrigin,
    serviceOrigin,
    // 起動時に 1 回だけ決める (識別子は処理中に変わらない)
    buildId = serverBuildId(),
  } = opts;
  const {
    cwd,
    pi,
    initError,
    catalog,
    prompts,
    store,
    workspace,
    appDb,
    notifications,
    archiveSettings,
    runtimeDiagnostics,
    modelSettings,
    oauthLogin,
    contentSettings,
    contentTrials,
    webSearchSettings,
    webSearchTest,
    voiceInputSettings,
    voiceInputSession,
    githubSettings,
    githubPublish,
    titleSummarySettings,
    titleSummaryTest,
    gitSettings,
    serve,
    serveTunnel,
    secrets,
    cloudflareSettings,
    cloudflareConnection,
    sharedContents,
    sharedContentExclusions,
    skillSandbox,
    skillArchiveSandbox,
    skillSourceSandbox,
    backup,
    conversationData,
  } = context;
  const appData = appDataGuard(appDb);
  const spaces = new SpaceStore(appDb);
  // 変更系は「何も保存していない」ことを state でも示す
  const appDataMutation = appDataGuard(appDb, { notStored: true });
  // 削除は会話ストア・ワークスペース・公開サービスの 3 つを跨ぐため、実体をここで組む
  const spaceDelete = createSpaceDelete({
    spaces,
    store,
    workspace,
    capabilities: conversationData.capabilities,
    serve,
    appDb,
    lock: conversationData.lock,
  });

  const healthRoutes = createHealthRoutes({
    pi,
    initError,
    cwd,
    store,
    appDb,
    archiveSettings,
    filePreviewPort,
    previewPort,
    ...(appOrigin === undefined ? {} : { appOrigin }),
    ...(filePreviewOrigin === undefined ? {} : { filePreviewOrigin }),
    ...(serviceOrigin === undefined ? {} : { serviceOrigin }),
    buildId,
    githubPublishAvailable: () => githubPublish.available(),
  });
  const runtimeRoutes = createRuntimeRoutes({
    pi,
    runtimeDiagnostics,
    contentSettings,
    webSearchSettings,
    titleSummarySettings,
    cloudflareSettings,
    serveTunnel,
  });
  const fileRoutes = createFileRoutes({ workspace, archiveSettings, sandbox: "isolated" });
  // プレビュー専用リスナー (別オリジン) 用。storage を有効にするため、応答は HTML プレビューのルートだけにする
  const previewFileRoutes = createFileRoutes({ workspace, archiveSettings, sandbox: "storage" });
  const catalogRoutes = createCatalogRoutes({ catalog, workspace, rootCwd: cwd });
  const promptRoutes = createPromptRoutes({ prompts });
  const skillFileRoutes = createSkillFileRoutes({ sandbox: skillSandbox, archive: skillArchiveSandbox });
  const skillSourceRoutes = createSkillSourceRoutes({
    sandbox: skillSourceSandbox,
    github: createGithubClient(opts.githubFetch),
  });
  const backupRoutes = createBackupRoutes({ backup });
  // 全削除は会話ストア・スペース・DB・サンドボックス・serve を跨ぐため、`SpaceStore` を作るここで組む
  const resetter = createConversationReset({
    store,
    spaces,
    db: appDb,
    sharedContents,
    workspace,
    capabilities: conversationData.capabilities,
    serve,
    lock: conversationData.lock,
  });
  const conversationRoutes = createConversationRoutes({ exporter: conversationData.exporter, resetter, spaces });
  const resetBlock = resetBlockGuard(conversationData.lock);
  const sessionRoutes = createSessionRoutes({ store, workspace, spaces, serve, githubPublish });
  const notificationRoutes = createNotificationRoutes({ notifications });
  const archiveRoutes = createArchiveRoutes({ archiveSettings });
  const modelSettingsRoutes = createModelSettingsRoutes({
    modelSettings,
    oauthLogin,
    syncModelDefinitions: () => store.syncModelDefinitions(),
  });
  const contentSettingsRoutes = createContentSettingsRoutes({ contentSettings, contentTrials });
  const cloudflareSettingsRoutes = createCloudflareSettingsRoutes({ cloudflareSettings, cloudflareConnection });
  const sharedContentRoutes = createSharedContentRoutes({ sharedContents });
  const sourceIconRoutes = createSourceIconRoutes({ sourceIcons: createSourceIconsService(appDb) });
  const sharedContentExclusionsRoutes = createSharedContentExclusionsRoutes({ sharedContentExclusions });
  const webSearchSettingsRoutes = createWebSearchSettingsRoutes({ webSearchSettings, test: webSearchTest });
  // 音声入力はキーが write-only。中継は raw の SDP を受けるため raw 本文の段で登録する
  const voiceInputRoutes = createVoiceInputRoutes({ voiceInputSettings, voiceInputSession });
  const githubSettingsRoutes = createGithubSettingsRoutes({ githubSettings });
  const githubPublishRoutes = createGithubPublishRoutes({ githubPublish, store });
  const titleSummaryRoutes = createTitleSummaryRoutes({ titleSummarySettings, test: titleSummaryTest });
  // Git の設定は全会話の commit identity を変えられるため、PUT / DELETE だけ same-origin 要求に絞る
  const gitSettingsRoutes = createGitSettingsRoutes({ gitSettings });
  // 環境変数の要求元 (sessionId) を cwd へ解決する唯一の点。client は cwd を送らない
  const secretRoutes = createSecretRoutes({
    secrets,
    scope: createSecretScope({ sessions: store }),
  });
  // serve は実績 (app-db) と稼働判定 (プローブ / サンドボックス) の両方を読むため、
  // アプリデータが使えないときは 503 で止める (空の実績へ黙って落とさない)
  const serveRoutes = createServeRoutes({ serve, tunnel: serveTunnel });
  const mutationOrigin = mutationOriginGuard(appOrigin);
  const sessionSpace = sessionSpaceGuard(spaces, store);
  const spaceContext = spaceContextGuard(spaces, store);
  const sameOriginOnly = sameOriginOnlyGuard(appOrigin);
  // 期限や URL を含む応答を、検証の 400 でも中間にキャッシュさせない
  const tunnelNoStore: MiddlewareHandler = async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  };
  return {
    appData,
    tunnelNoStore,
    appDataMutation,
    mutationOrigin,
    resetBlock,
    sessionSpace,
    spaceContext,
    sameOriginOnly,
    spaces,
    spaceDelete,
    healthRoutes,
    runtimeRoutes,
    fileRoutes,
    previewFileRoutes,
    catalogRoutes,
    promptRoutes,
    skillFileRoutes,
    skillSourceRoutes,
    backupRoutes,
    conversationRoutes,
    sessionRoutes,
    notificationRoutes,
    archiveRoutes,
    modelSettingsRoutes,
    contentSettingsRoutes,
    cloudflareSettingsRoutes,
    sourceIconRoutes,
    sharedContentRoutes,
    sharedContentExclusionsRoutes,
    webSearchSettingsRoutes,
    voiceInputRoutes,
    githubSettingsRoutes,
    githubPublishRoutes,
    titleSummaryRoutes,
    gitSettingsRoutes,
    secretRoutes,
    serveRoutes,
    clientDistDir,
    filePreviewPort,
    filePreviewOrigin,
  };
}
