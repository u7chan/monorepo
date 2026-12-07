/**
 * GitHub 同期元の API。GitHub からの取得は BFF が行い (子プロセスは使わない)、展開・検証・反映は
 * サンドボックスに任せる。確認で固定した ID とコミット以外は反映の経路に入らない。
 */
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { messageFor } from "../errors";
import type { GithubClient } from "../github-repository";
import { sandboxFailure, sandboxNotConfigured, statusCodeOf } from "../http";
import { SandboxRequestError, type SandboxSkillSourceClient } from "../sandbox/client";
import type { SandboxSkillSource } from "../sandbox/protocol";
import {
  SandboxSkillSourcePreviewSchema,
  SandboxSkillSourceSchema,
  SandboxSkillSourcesSchema,
  type ApplySkillSourceBody,
  type PreviewSkillSourceBody,
  type SkillSource,
} from "../schema";
import { parseGithubRepositoryUrl } from "../skill-source";

const INVALID_RESPONSE = "サンドボックスの同期元の応答が不正です";

function toSkillSource({ skills, ...source }: SandboxSkillSource): SkillSource {
  return { ...source, skillNames: skills.map((skill) => skill.name) };
}

function failure(c: Context, error: unknown) {
  if (error instanceof SandboxRequestError) return sandboxFailure(c, error);
  return c.json({ error: messageFor(error) }, (statusCodeOf(error) ?? 502) as ContentfulStatusCode);
}

export function createSkillSourceRoutes({
  sandbox,
  github,
}: {
  sandbox: SandboxSkillSourceClient | null;
  github: GithubClient;
}) {
  return {
    list: async (c: Context) => {
      if (!sandbox) return sandboxNotConfigured(c);
      try {
        const parsed = SandboxSkillSourcesSchema.safeParse(await sandbox.listSkillSources());
        if (!parsed.success) return c.json({ error: INVALID_RESPONSE }, 502);
        return c.json({ sources: parsed.data.sources.map(toSkillSource) });
      } catch (error) {
        return failure(c, error);
      }
    },

    /** `url` は初回の取り込み、`repoId` は登録済みの同期元の確認 */
    preview: async (c: Context, body: PreviewSkillSourceBody) => {
      if (!sandbox) return sandboxNotConfigured(c);
      const signal = c.req.raw.signal;
      try {
        let target: { owner: string; repo: string };
        const expectedId = "repoId" in body ? body.repoId : undefined;
        if ("url" in body) {
          const parsed = parseGithubRepositoryUrl(body.url);
          if (!parsed.ok) return c.json({ error: parsed.reason }, 400);
          target = parsed;
        } else {
          const { sources } = await sandbox.listSkillSources();
          const source = sources.find((item) => item.repoId === body.repoId);
          if (!source) return c.json({ error: "同期元が見つかりません" }, 404);
          target = source;
        }
        const repository = await github.repository(target.owner, target.repo, signal);
        if (expectedId !== undefined && repository.id !== expectedId) {
          return c.json({ error: "GitHub のリポジトリ ID が登録時と異なるため中止しました" }, 409);
        }
        const commit = await github.headCommit(repository, signal);
        const preview = SandboxSkillSourcePreviewSchema.safeParse(
          await sandbox.previewSkillSource({
            repoId: repository.id,
            owner: repository.owner,
            repo: repository.repo,
            commit,
            body: await github.archive(repository, commit, signal),
            signal,
          }),
        );
        if (!preview.success) return c.json({ error: INVALID_RESPONSE }, 502);
        if (expectedId !== undefined && preview.data.mode !== "sync") {
          return c.json({ error: "確認の間に同期元が解除されました" }, 409);
        }
        return c.json(preview.data);
      } catch (error) {
        return failure(c, error);
      }
    },

    apply: async (c: Context, body: ApplySkillSourceBody) => {
      if (!sandbox) return sandboxNotConfigured(c);
      try {
        const parsed = SandboxSkillSourceSchema.safeParse(await sandbox.applySkillSource(body.token));
        if (!parsed.success) return c.json({ error: INVALID_RESPONSE }, 502);
        return c.json(toSkillSource(parsed.data));
      } catch (error) {
        return failure(c, error);
      }
    },

    remove: async (c: Context) => {
      if (!sandbox) return sandboxNotConfigured(c);
      const repoId = Number(c.req.query("repoId"));
      const revision = c.req.query("revision") ?? "";
      if (!Number.isSafeInteger(repoId) || repoId <= 0 || !revision) {
        return c.json({ error: "repoId and revision are required" }, 400);
      }
      try {
        await sandbox.removeSkillSource(repoId, revision);
        return c.body(null, 204);
      } catch (error) {
        return failure(c, error);
      }
    },
  };
}
