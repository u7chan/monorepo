import type { Context } from "hono";
import type { AgentCatalog } from "../agents";
import { COMMON_SKILLS_DIR } from "../app-paths";
import { builtinSkillEntries } from "../builtin-skills";
import { composeFileSkills, listSyncedSkills } from "../file-skills";
import { sandboxFailure, sandboxNotConfigured } from "../http";
import { SandboxRequestError, type SandboxWorkspaceClient } from "../sandbox/client";
import {
  SandboxSkillsSchema,
  type CreateAgentBody,
  type CreateUploadedAgentIconBody,
  type ReorderAgentsBody,
  type UpdateAgentBody,
} from "../schema";

export function createCatalogRoutes({
  catalog,
  workspace,
  rootCwd,
}: {
  catalog: AgentCatalog;
  /** ファイルスキル (GET /api/skills/files) の取得元。未設定なら 503 */
  workspace: SandboxWorkspaceClient | null;
  /** 表示用の root 相対パスを組むためのワークスペース root */
  rootCwd: string;
}) {
  // ビルトインはユーザー定義の行に無いので、ルートで明示的に区別して 400 を返す
  const isBuiltin = (c: Context) => (c.req.param("id") ?? "") === catalog.builtinAgent().id;

  // body は route で形・型を検証済み。キー省略の解釈と正規化は catalog が正
  const updateAgent = (c: Context, body: UpdateAgentBody) => {
    if (isBuiltin(c)) return c.json({ error: "Built-in agent cannot be updated" }, 400);
    const agent = catalog.updateAgent(c.req.param("id") ?? "", body);
    if (!agent) return c.json({ error: "Agent not found" }, 404);
    return c.json({ agent });
  };

  return {
    snapshot: (c: Context) => c.json(catalog.snapshot()),

    createAgent: (c: Context, body: CreateAgentBody) => c.json({ agent: catalog.createAgent(body) }, 201),

    /** 応答は並べ替え後の一覧。クライアントはこれをそのまま採用する (定義は順序で書き換えない) */
    reorderAgents: (c: Context, body: ReorderAgentsBody) => c.json({ agents: catalog.reorderAgents(body.ids) }),

    updateAgent,

    removeAgent: (c: Context) => {
      if (isBuiltin(c)) return c.json({ error: "Built-in agent cannot be deleted" }, 400);
      if (!catalog.removeAgent(c.req.param("id") ?? "")) {
        return c.json({ error: "Agent not found" }, 404);
      }
      return c.json({ ok: true });
    },

    createUploadedIcon: (c: Context, body: CreateUploadedAgentIconBody) => {
      const { icon, created } = catalog.saveUploadedIcon(body.dataUrl);
      return c.json({ icon }, created ? 201 : 200);
    },

    removeUploadedIcon: (c: Context) => {
      if (!catalog.removeUploadedIcon(c.req.param("id") ?? "")) {
        return c.json({ error: "Uploaded icon not found" }, 404);
      }
      return c.json({ ok: true });
    },

    /**
     * 共通スキル (`<root>/.agents/skills`) と組み込みスキルの一覧。同名は優先順位
     * (project > user > builtin) で一意化済みで、影になったファイル側は shadowed、上書きされた組み込みは
     * overridden に入る。旧 DB カタログの CRUD API は置かず、新しい API へも転送しない
     * (利用者には通常の未対応 API として 404 になる)。
     */
    listFileSkills: async (c: Context) => {
      if (!workspace) return sandboxNotConfigured(c);
      // 組み込みはサンドボックスに依らないので、共通スキルの走査に失敗してもここは常に返す
      const builtin = { scope: "builtin", entries: builtinSkillEntries(rootCwd) } as const;
      try {
        const manual = await workspace.listSkills(COMMON_SKILLS_DIR).catch((error: unknown) => {
          // 置き場が無いだけの 404 は空の一覧にする (セッション側の発見と同じ扱い。新規 workspace をエラーにしない)
          if (error instanceof SandboxRequestError && error.status === 404) return { skills: [] };
          throw error;
        });
        const parsed = SandboxSkillsSchema.safeParse(manual);
        if (!parsed.success) return c.json({ error: "サンドボックスのスキル一覧が不正です" }, 502);
        const entries = [...parsed.data.skills, ...(await listSyncedSkills(workspace, true))];
        return c.json(composeFileSkills([{ scope: "user", entries }, builtin], rootCwd).response);
      } catch (error) {
        return sandboxFailure(c, error);
      }
    },
  };
}
