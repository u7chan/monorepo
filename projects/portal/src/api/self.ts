// portal 自身の稼働タグ・新着確認と、セルフデプロイの起動。
// コンテナ一覧（/api/containers）には portal 自身を出さないまま、
// Settings からのワンタップ更新だけを独立して提供する。

import {
  deployableImageSource,
  findNewestImageTag,
  hasImageDigest,
  isDeployableImageTag,
  parseImageReference,
  type ImageSource,
} from "../lib/image";
import { isJsonRequest, isSameOriginRequest } from "../lib/request";
import { fetchSelfContainer } from "../services/docker";
import { DEPLOY_WORKFLOW_URL, dispatchDeploy } from "../services/github";
import { isMockMode, mockImageTagsForSource, recordMockDeploy } from "../services/mockData";
import type {
  Container,
  ImageTagOption,
  SelfStatusResponse,
  SelfUpdateInfo,
} from "../types/container";
import { cachedTagOptions, findContainerImageUpdate, type TagLoader } from "./imageUpdates";
import type { DeployDispatcher } from "./deployments";
import { crossOriginResponse, deployErrorResponse } from "./responses";

export type SelfContainerLoader = () => Promise<Container | undefined>;

const SELF_DEPLOY_TARGET = "portal";
const SELF_MONOREPO_PROJECT = "portal";

function resolveSelfDeploySource(
  container: Container | undefined,
): { container: Container; deployTarget: string; source: ImageSource } | undefined {
  if (!container || !container.canDeploy || container.deployTarget !== SELF_DEPLOY_TARGET) {
    return undefined;
  }

  const source = deployableImageSource(container.image);
  if (source?.kind !== "monorepo" || source.project !== SELF_MONOREPO_PROJECT) {
    return undefined;
  }

  return { container, deployTarget: container.deployTarget, source };
}

/**
 * portal コンテナと取得済みタグ一覧から、Settings に返す更新状態を組み立てる。
 */
export function buildSelfStatus(
  container: Container | undefined,
  tags: readonly ImageTagOption[] | undefined,
  now: number = Date.now(),
): Omit<SelfStatusResponse, "timestamp"> {
  if (!container) {
    return {
      canDeploy: false,
      containerId: null,
      currentTag: null,
      update: null,
    };
  }

  const currentTag = parseImageReference(container.image).tag ?? null;
  const resolved = resolveSelfDeploySource(container);
  if (!resolved) {
    return {
      canDeploy: false,
      containerId: container.id,
      currentTag,
      update: null,
    };
  }

  let update: SelfUpdateInfo | null = null;
  if (!hasImageDigest(container.image) && tags && tags.length > 0) {
    const newer = findContainerImageUpdate(container, tags, now);
    if (newer) {
      update = {
        latestTag: newer.tag,
        ...(newer.createdAt ? { createdAt: newer.createdAt } : {}),
        isNewer: true,
      };
    } else if (!currentTag || currentTag === "latest") {
      // latest 稼働時はどのビルドか判別できないため新着扱いにしないが、
      // 初回に不変タグへ切り替えられるよう最新タグを候補として返す。
      const newest = findNewestImageTag(tags);
      if (newest) {
        update = {
          latestTag: newest.tag,
          ...(newest.createdAt ? { createdAt: newest.createdAt } : {}),
          isNewer: false,
        };
      }
    }
  }

  return {
    canDeploy: true,
    containerId: container.id,
    currentTag,
    update,
  };
}

export async function getSelfStatus(
  _req: Request,
  loadSelf: SelfContainerLoader = fetchSelfContainer,
  loadTags: TagLoader = cachedTagOptions,
): Promise<Response> {
  try {
    const container = await loadSelf();
    const resolved = resolveSelfDeploySource(container);

    let tags: readonly ImageTagOption[] | undefined;
    if (resolved && !hasImageDigest(resolved.container.image)) {
      if (isMockMode()) {
        tags = mockImageTagsForSource(resolved.source);
      } else {
        try {
          tags = await loadTags(resolved.source);
        } catch {
          tags = [];
        }
      }
    }

    const status = buildSelfStatus(container, tags);
    return Response.json({
      ...status,
      timestamp: new Date().toISOString(),
    } satisfies SelfStatusResponse);
  } catch (error) {
    console.error("Error fetching self status:", error);
    return Response.json(
      {
        error: "Failed to fetch self status",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}

export type SelfDeploymentRequestParseResult =
  | { ok: true; tag: string }
  | { ok: false; error: string };

export function parseSelfDeploymentRequest(body: unknown): SelfDeploymentRequestParseResult {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Invalid request body" };
  }

  const { tag } = body as Record<string, unknown>;
  if (typeof tag !== "string") {
    return { ok: false, error: "tag is required" };
  }
  if (!isDeployableImageTag(tag)) {
    return { ok: false, error: "Invalid image tag" };
  }

  return { ok: true, tag };
}

export async function postSelfDeployment(
  req: Request,
  loadSelf: SelfContainerLoader = fetchSelfContainer,
  triggerDeploy: DeployDispatcher = dispatchDeploy,
): Promise<Response> {
  if (!isSameOriginRequest(req)) {
    return crossOriginResponse();
  }
  if (!isJsonRequest(req)) {
    return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseSelfDeploymentRequest(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const container = await loadSelf();
    const resolved = resolveSelfDeploySource(container);
    if (!resolved) {
      return Response.json({ error: "Self deploy is not available" }, { status: 409 });
    }

    if (isMockMode()) {
      recordMockDeploy(resolved.container.name, parsed.tag);
      return Response.json(
        {
          target: resolved.deployTarget,
          tag: parsed.tag,
          workflowUrl: DEPLOY_WORKFLOW_URL,
        },
        { status: 202 },
      );
    }

    const workflowUrl = await triggerDeploy(resolved.deployTarget, parsed.tag);
    return Response.json(
      { target: resolved.deployTarget, tag: parsed.tag, workflowUrl },
      { status: 202 },
    );
  } catch (error) {
    return deployErrorResponse(error);
  }
}
