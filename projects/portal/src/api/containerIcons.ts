import { defaultContainerIconCache, type ContainerIconCache } from "../services/containerIcon";
import { fetchContainers } from "../services/docker";
import { isMockMode } from "../services/mockData";
import type { Container } from "../types/container";

export type ContainerLoader = () => Promise<Container[]>;

export interface ContainerIconParams {
  id: string;
}

const CONTAINER_LIST_CACHE_TTL_MS = 3000;
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * アイコン取得用にコンテナ一覧を短期キャッシュし、並列リクエストの docker ps を 1 回にまとめる。
 */
export function createContainerListCache(
  loadContainers: ContainerLoader,
  now: () => number = Date.now,
  ttlMs: number = CONTAINER_LIST_CACHE_TTL_MS,
): ContainerLoader {
  let cached: { containers: Container[]; expiresAt: number } | null = null;
  let inFlight: Promise<Container[]> | null = null;

  return () => {
    if (cached && cached.expiresAt > now()) {
      return Promise.resolve(cached.containers);
    }

    if (inFlight) {
      return inFlight;
    }

    const request = Promise.resolve()
      .then(() => loadContainers())
      .then((containers) => {
        cached = { containers, expiresAt: now() + ttlMs };
        return containers;
      })
      .finally(() => {
        inFlight = null;
      });

    inFlight = request;
    return request;
  };
}

const loadAllContainers: ContainerLoader = createContainerListCache(() => fetchContainers(true));

export async function getContainerIcon(
  _req: Request,
  params: ContainerIconParams,
  loadContainers: ContainerLoader = loadAllContainers,
  iconCache: ContainerIconCache = defaultContainerIconCache,
): Promise<Response> {
  try {
    const containers = await loadContainers();
    const container = containers.find((item) => item.id === params.id);
    if (!container) {
      return Response.json({ error: "Container not found" }, { status: 404 });
    }

    const result =
      iconCache === defaultContainerIconCache && isMockMode()
        ? { kind: "none" as const }
        : await iconCache.resolve(container);
    if (result.kind === "none") {
      return new Response(null, {
        status: 204,
        headers: {
          "Cache-Control": "no-store",
        },
      });
    }

    return new Response(Buffer.from(result.icon.body), {
      status: 200,
      headers: {
        "Content-Type": result.icon.contentType,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": ICON_CSP,
      },
    });
  } catch (error) {
    console.error("Error fetching container icon:", error);
    return Response.json(
      {
        error: "Failed to fetch container icon",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
