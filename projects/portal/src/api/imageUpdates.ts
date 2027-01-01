// 稼働中のイメージより新しいビルドが GHCR に届いているかの判定。
// 一覧は 30 秒ごとに更新されるため、タグ取得は project ごとにキャッシュして
// GitHub API のレート制限に当たらないようにする。

import {
  deployableImageSource,
  findNewerImageTag,
  findNewestImageTag,
  hasImageDigest,
  imageSourceKey,
  isDeployableImageTag,
  parseImageReference,
  type ImageSource,
} from "../lib/image";
import { fetchContainers } from "../services/docker";
import { listImageTagsForSource } from "../services/github";
import { isMockMode, mockImageTagsForSource } from "../services/mockData";
import type { Container, ImageTagOption, ImageUpdate } from "../types/container";

export type ContainerLoader = () => Promise<Container[]>;
export type TagLoader = (source: ImageSource) => Promise<readonly ImageTagOption[]>;

const TAG_CACHE_TTL_MS = 5 * 60 * 1000;
const TAG_FAILURE_TTL_MS = 60 * 1000;

/**
 * タグ一覧の取得を project ごとにキャッシュする。
 *
 * Why not: 成功だけでなく失敗も短くキャッシュする。token 切れなどで毎回失敗する間、
 * 30 秒ごとに同じ GitHub API を叩き続けないため。失敗は 1 分で取り直す。
 */
export function createTagCache(
  loadTags: TagLoader,
  now: () => number = Date.now,
  logError: (message: string, error: unknown) => void = console.warn,
): TagLoader {
  const cache = new Map<string, { tags: readonly ImageTagOption[]; expiresAt: number }>();
  const inFlight = new Map<string, Promise<readonly ImageTagOption[]>>();

  return (source) => {
    const key = imageSourceKey(source);
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) {
      return Promise.resolve(cached.tags);
    }

    // 同じ source の取得中に別のリクエストが来たら、同じ Promise を返す。
    // 個別に取得すると、後から終わった失敗が成功したキャッシュを上書きする。
    const pending = inFlight.get(key);
    if (pending) {
      return pending;
    }

    // loadTags が同期的に throw しても inFlight へ登録してから実行する。
    const request = Promise.resolve()
      .then(() => loadTags(source))
      .then((tags) => {
        cache.set(key, { tags, expiresAt: now() + TAG_CACHE_TTL_MS });
        return tags;
      })
      .catch((error) => {
        logError(`Failed to load image tags for ${key}:`, error);
        cache.set(key, { tags: [], expiresAt: now() + TAG_FAILURE_TTL_MS });
        return [];
      })
      .finally(() => {
        inFlight.delete(key);
      });

    inFlight.set(key, request);
    return request;
  };
}

export const cachedTagOptions = createTagCache(listImageTagsForSource);

/** 新着判定の対象になるイメージ取得元。Deploy を出さないコンテナは対象外。 */
function deployableSources(containers: readonly Container[]): ImageSource[] {
  const sources = new Map<string, ImageSource>();

  for (const container of containers) {
    if (!container.canDeploy) {
      continue;
    }

    const source = deployableImageSource(container.image);
    if (source) {
      sources.set(imageSourceKey(source), source);
    }
  }

  return [...sources.values()];
}

// docker ps の CreatedAt は "2026-11-27 10:15:30 +0900 JST" の形で、Date.parse が読めない。
const DOCKER_CREATED_AT_PATTERN = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4})\b/;

function containerCreatedAt(created: string | undefined): number | undefined {
  if (!created) {
    return undefined;
  }

  const docker = DOCKER_CREATED_AT_PATTERN.exec(created);
  const time = Date.parse(docker ? `${docker[1]}T${docker[2]}${docker[3]}` : created);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * 現在のタグが、世代の保持で GHCR から消えたものか。消えたタグは残っているどのタグより古い。
 *
 * Why not: 一覧の取得より後に作られたコンテナは、まだ一覧に載っていない新しいタグで
 * 動いている可能性があるため、消えたと断定しない。一覧は最長で TAG_CACHE_TTL_MS 古いので、
 * それより前に作られたコンテナなら、一覧の取得はコンテナの作成より後になる。
 * 作成日時を読めないときも断定しない。誤って New を出すより、出さない方を選ぶ。
 */
function isPrunedTag(
  tags: readonly ImageTagOption[],
  currentTag: string,
  container: Container,
  now: number,
): boolean {
  if (!isDeployableImageTag(currentTag) || tags.some((option) => option.tag === currentTag)) {
    return false;
  }

  const createdAt = containerCreatedAt(container.created);
  return createdAt !== undefined && createdAt <= now - TAG_CACHE_TTL_MS;
}

/**
 * 単一コンテナの稼働中タグと取得済みタグ一覧から、新着ビルドを判定する。
 */
export function findContainerImageUpdate(
  container: Container,
  tags: readonly ImageTagOption[] | undefined,
  now: number = Date.now(),
): ImageTagOption | undefined {
  if (!container.canDeploy) {
    return undefined;
  }

  const source = deployableImageSource(container.image);
  if (!source || hasImageDigest(container.image)) {
    return undefined;
  }

  const currentTag = parseImageReference(container.image).tag;
  if (!tags || !currentTag) {
    return undefined;
  }

  // 外部リリースの一覧は安定版だけなので、載っていないことを「古くて消えた」とみなさない。
  // プレリリースや可変タグは、一覧の最新版より新しい可能性がある。
  return source.kind === "monorepo" && isPrunedTag(tags, currentTag, container, now)
    ? findNewestImageTag(tags)
    : findNewerImageTag(tags, currentTag);
}

/**
 * 取得済みのタグ一覧から、新着のあるコンテナだけを選ぶ。
 * タグが取れなかった project は空の一覧として渡され、印を出さない。
 */
export function collectImageUpdates(
  containers: readonly Container[],
  tagsBySource: ReadonlyMap<string, readonly ImageTagOption[]>,
  now: number = Date.now(),
): ImageUpdate[] {
  const updates: ImageUpdate[] = [];

  for (const container of containers) {
    const source = deployableImageSource(container.image);
    if (!source) {
      continue;
    }

    const newer = findContainerImageUpdate(
      container,
      tagsBySource.get(imageSourceKey(source)),
      now,
    );
    if (!newer) {
      continue;
    }

    updates.push({
      containerId: container.id,
      latestTag: newer.tag,
      createdAt: newer.createdAt,
    });
  }

  return updates;
}

async function loadTagsBySource(
  sources: readonly ImageSource[],
  loadTags: TagLoader,
): Promise<Map<string, readonly ImageTagOption[]>> {
  const entries = await Promise.all(
    sources.map(async (source) => {
      const key = imageSourceKey(source);
      try {
        return [key, await loadTags(source)] as const;
      } catch {
        // 1 つの source が取れなくても、他の source の新着は出したい。
        return [key, []] as const;
      }
    }),
  );

  return new Map(entries);
}

const loadAllContainers: ContainerLoader = () => fetchContainers(true);

export async function getImageUpdates(
  _req: Request,
  loadContainers: ContainerLoader = loadAllContainers,
  loadTags: TagLoader = cachedTagOptions,
): Promise<Response> {
  try {
    const containers = await loadContainers();
    const sources = deployableSources(containers);
    const tagsBySource = isMockMode()
      ? new Map(
          sources.map(
            (source) => [imageSourceKey(source), mockImageTagsForSource(source)] as const,
          ),
        )
      : await loadTagsBySource(sources, loadTags);

    return Response.json({
      updates: collectImageUpdates(containers, tagsBySource),
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Error fetching image updates:", error);
    return Response.json(
      {
        error: "Failed to fetch image updates",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
