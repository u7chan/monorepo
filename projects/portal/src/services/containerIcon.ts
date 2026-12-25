import {
  dedupeUrls,
  parseIconLinks,
  parseManifestIconCandidates,
  resolveContainerIconTarget,
  resolveSameOriginHttpsUrl,
} from "../lib/containerIcon";
import { isPortReachable } from "../lib/containerState";
import type { Container } from "../types/container";

export interface FetchedIcon {
  body: Uint8Array;
  contentType: string;
}

export type IconLookupResult = { kind: "hit"; icon: FetchedIcon } | { kind: "none" };

export type IconFetcher = (url: string, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 3000;
const TOTAL_DISCOVERY_TIMEOUT_MS = 6000;
const MAX_REDIRECTS = 3;
const MAX_MANIFEST_CANDIDATES = 3;
const MAX_ICON_CANDIDATES = 6;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_ICON_BYTES = 1024 * 1024;
const ICON_CACHE_TTL_MS = 60 * 60 * 1000;
const ICON_MISS_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

export interface DiscoverContainerIconOptions {
  now?: () => number;
  totalTimeoutMs?: number;
}

interface DiscoveryBudget {
  remainingMs: () => number;
}

type SameOriginFetchResult =
  | { kind: "ok"; response: Response; finalUrl: string }
  | { kind: "rejected" }
  | { kind: "network-error" };

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "image/avif",
]);

function normalizeContentType(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const type = header.split(";")[0]?.trim().toLowerCase();
  return type || null;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      void response.body?.cancel();
      return null;
    }
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function fetchSameOrigin(
  url: string,
  targetOrigin: string,
  fetcher: IconFetcher,
  accept: string,
  budget: DiscoveryBudget,
): Promise<SameOriginFetchResult> {
  let currentUrl = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remaining = budget.remainingMs();
    if (remaining <= 0) {
      return { kind: "network-error" };
    }

    let response: Response;
    try {
      response = await fetcher(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: accept },
        signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
      });
    } catch {
      return { kind: "network-error" };
    }

    if (isRedirectStatus(response.status)) {
      const location = response.headers.get("location");
      void response.body?.cancel();
      const nextUrl = resolveSameOriginHttpsUrl(location ?? undefined, currentUrl, targetOrigin);
      if (!nextUrl) {
        return { kind: "rejected" };
      }
      currentUrl = nextUrl;
      continue;
    }

    return { kind: "ok", response, finalUrl: currentUrl };
  }

  return { kind: "rejected" };
}

type TextFetchResult =
  | { kind: "ok"; text: string; finalUrl: string }
  | { kind: "miss" }
  | { kind: "network-error" };

async function fetchText(
  url: string,
  targetOrigin: string,
  fetcher: IconFetcher,
  accept: string,
  maxBytes: number,
  allowedTypes: readonly string[],
  budget: DiscoveryBudget,
): Promise<TextFetchResult> {
  const fetched = await fetchSameOrigin(url, targetOrigin, fetcher, accept, budget);
  if (fetched.kind === "network-error") {
    return { kind: "network-error" };
  }
  if (fetched.kind === "rejected") {
    return { kind: "miss" };
  }

  const { response, finalUrl } = fetched;
  if (!response.ok) {
    void response.body?.cancel();
    return { kind: "miss" };
  }

  const contentType = normalizeContentType(response.headers.get("content-type"));
  if (!contentType || !allowedTypes.some((type) => contentType === type)) {
    void response.body?.cancel();
    return { kind: "miss" };
  }

  const bytes = await readBodyWithLimit(response, maxBytes);
  if (!bytes || bytes.byteLength === 0) {
    return { kind: "miss" };
  }

  return { kind: "ok", text: new TextDecoder().decode(bytes), finalUrl };
}

type IconFetchResult =
  | { kind: "ok"; icon: FetchedIcon }
  | { kind: "miss" }
  | { kind: "network-error" };

async function fetchIcon(
  url: string,
  targetOrigin: string,
  fetcher: IconFetcher,
  budget: DiscoveryBudget,
): Promise<IconFetchResult> {
  const fetched = await fetchSameOrigin(url, targetOrigin, fetcher, "image/*,*/*;q=0.8", budget);
  if (fetched.kind === "network-error") {
    return { kind: "network-error" };
  }
  if (fetched.kind === "rejected") {
    return { kind: "miss" };
  }

  const { response } = fetched;
  if (!response.ok) {
    void response.body?.cancel();
    return { kind: "miss" };
  }

  const contentType = normalizeContentType(response.headers.get("content-type"));
  if (!contentType || !ALLOWED_IMAGE_TYPES.has(contentType)) {
    void response.body?.cancel();
    return { kind: "miss" };
  }

  const body = await readBodyWithLimit(response, MAX_ICON_BYTES);
  if (!body || body.byteLength === 0) {
    return { kind: "miss" };
  }

  return { kind: "ok", icon: { body, contentType } };
}

async function tryIconCandidates(
  urls: readonly string[],
  targetOrigin: string,
  fetcher: IconFetcher,
  attempted: Set<string>,
  budget: DiscoveryBudget,
): Promise<FetchedIcon | null> {
  for (const url of urls) {
    if (attempted.has(url)) continue;
    attempted.add(url);

    const result = await fetchIcon(url, targetOrigin, fetcher, budget);
    if (result.kind === "ok") {
      return result.icon;
    }
    if (result.kind === "network-error") {
      return null;
    }
  }
  return null;
}

/**
 * 対象 URL から PWA manifest → apple-touch-icon → favicon → /favicon.ico の順でアイコンを探す。
 */
export async function discoverContainerIcon(
  targetUrl: string,
  fetcher: IconFetcher = fetch,
  options: DiscoverContainerIconOptions = {},
): Promise<FetchedIcon | null> {
  let targetOrigin: string;
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "https:") {
      return null;
    }
    targetOrigin = parsed.origin;
  } catch {
    return null;
  }

  const now = options.now ?? Date.now;
  const deadline = now() + (options.totalTimeoutMs ?? TOTAL_DISCOVERY_TIMEOUT_MS);
  const budget: DiscoveryBudget = {
    remainingMs: () => deadline - now(),
  };

  const htmlResult = await fetchText(
    targetUrl,
    targetOrigin,
    fetcher,
    "text/html,application/xhtml+xml",
    MAX_HTML_BYTES,
    ["text/html", "application/xhtml+xml"],
    budget,
  );
  if (htmlResult.kind === "network-error") {
    return null;
  }

  const parsedLinks =
    htmlResult.kind === "ok"
      ? parseIconLinks(htmlResult.text, htmlResult.finalUrl, targetOrigin)
      : { manifestUrls: [], appleTouchIcons: [], favicons: [] };

  const manifestCandidates = dedupeUrls([
    ...parsedLinks.manifestUrls,
    `${targetOrigin}/manifest.webmanifest`,
  ]).slice(0, MAX_MANIFEST_CANDIDATES);
  const manifestIcons: string[] = [];

  for (const manifestUrl of manifestCandidates) {
    const manifestResult = await fetchText(
      manifestUrl,
      targetOrigin,
      fetcher,
      "application/manifest+json,application/json;q=0.9",
      MAX_MANIFEST_BYTES,
      ["application/manifest+json", "application/json"],
      budget,
    );
    if (manifestResult.kind === "network-error") {
      return null;
    }
    if (manifestResult.kind === "miss") {
      continue;
    }

    let manifestJson: unknown;
    try {
      manifestJson = JSON.parse(manifestResult.text);
    } catch {
      continue;
    }

    const icons = parseManifestIconCandidates(manifestJson, manifestResult.finalUrl, targetOrigin);
    if (icons.length > 0) {
      manifestIcons.push(...icons);
      break;
    }
  }

  const orderedCandidates = dedupeUrls([
    ...manifestIcons,
    ...parsedLinks.appleTouchIcons.map((item) => item.url),
    `${targetOrigin}/apple-touch-icon.png`,
    ...parsedLinks.favicons.map((item) => item.url),
    `${targetOrigin}/favicon.ico`,
  ]).slice(0, MAX_ICON_CANDIDATES);

  return tryIconCandidates(orderedCandidates, targetOrigin, fetcher, new Set(), budget);
}

interface CacheEntry {
  icon: FetchedIcon | null;
  expiresAt: number;
}

export interface ContainerIconCache {
  resolve: (container: Container) => Promise<IconLookupResult>;
}

/**
 * ターゲット URL ごとにアイコンをキャッシュする。
 * Why not: 一時失敗やコンテナ停止で既存の成功キャッシュを消さない。停止中も直近のアイコンを見せるため。
 */
export function createContainerIconCache(
  discover: (targetUrl: string) => Promise<FetchedIcon | null> = discoverContainerIcon,
  now: () => number = Date.now,
): ContainerIconCache {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<IconLookupResult>>();

  const saveEntry = (key: string, entry: CacheEntry) => {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  };

  return {
    resolve(container) {
      const targetUrl = resolveContainerIconTarget(container);
      if (!targetUrl) {
        return Promise.resolve({ kind: "none" });
      }

      const cached = cache.get(targetUrl);
      const reachable = isPortReachable(container.state);

      if (cached && (!reachable || cached.expiresAt > now())) {
        return Promise.resolve(cached.icon ? { kind: "hit", icon: cached.icon } : { kind: "none" });
      }

      if (!reachable) {
        return Promise.resolve({ kind: "none" });
      }

      const pending = inFlight.get(targetUrl);
      if (pending) {
        return pending;
      }

      const request = Promise.resolve()
        .then(() => discover(targetUrl))
        .catch(() => null)
        .then((icon): IconLookupResult => {
          if (icon) {
            saveEntry(targetUrl, { icon, expiresAt: now() + ICON_CACHE_TTL_MS });
            return { kind: "hit", icon };
          }

          const previousIcon = cache.get(targetUrl)?.icon ?? null;
          saveEntry(targetUrl, {
            icon: previousIcon,
            expiresAt: now() + ICON_MISS_TTL_MS,
          });
          return previousIcon ? { kind: "hit", icon: previousIcon } : { kind: "none" };
        })
        .finally(() => {
          inFlight.delete(targetUrl);
        });

      inFlight.set(targetUrl, request);
      return request;
    },
  };
}

export const defaultContainerIconCache = createContainerIconCache();
