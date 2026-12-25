import type { Container } from "../types/container";
import { isHttpsUrl, orderLinks } from "./ports";

export interface IconLinkCandidate {
  url: string;
  sizes?: string;
  type?: string;
}

export interface ParsedIconLinks {
  manifestUrls: string[];
  appleTouchIcons: IconLinkCandidate[];
  favicons: IconLinkCandidate[];
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  "#39": "'",
};

const TARGET_PWA_ICON_SIZE = 192;
const TARGET_APPLE_ICON_SIZE = 180;
const MIN_PREFERRED_SIZE = 64;
const MIN_PREFERRED_FAVICON_SIZE = 32;

/**
 * コンテナのアイコン取得先 URL を 1 つだけ返す。
 * 対象は HTTPS の入口だけ。複数 URL を持つコンテナは orderLinks 先頭（本体ポート側）を代表にする。
 */
export function resolveContainerIconTarget(container: Container): string | null {
  if (container.hidden) {
    return null;
  }

  if (container.url) {
    return isHttpsUrl(container.url) ? container.url : null;
  }

  const firstHttps = orderLinks(container.ports, container.urls).find(
    (link): link is { portNumber: number; url: string } =>
      link.url !== undefined && isHttpsUrl(link.url),
  );
  return firstHttps?.url ?? null;
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#39|amp|quot|apos|lt|gt);/gi, (match, name: string) => {
    return HTML_ENTITIES[name.toLowerCase()] ?? match;
  });
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(tag)) !== null) {
    const rawName = match[1];
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(rawValue.trim());
  }

  return attrs;
}

/**
 * 相対 URL を baseUrl で解決し、targetOrigin と同一の HTTPS URL だけ返す。
 * Why not: 別オリジンや http: を許すと、応答 HTML / manifest 経由で SSRF の足掛かりになる。
 */
export function resolveSameOriginHttpsUrl(
  rawUrl: string | undefined,
  baseUrl: string,
  targetOrigin: string,
): string | null {
  if (!rawUrl) {
    return null;
  }

  try {
    const resolved = new URL(rawUrl, baseUrl);
    if (resolved.protocol !== "https:" || resolved.origin !== targetOrigin) {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function parseMaxIconSize(sizes: string | undefined): number | null {
  if (!sizes) {
    return null;
  }

  let max: number | null = null;
  for (const token of sizes.toLowerCase().split(/\s+/)) {
    const match = /^(\d+)x(\d+)$/.exec(token);
    if (!match) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      continue;
    }
    const dim = Math.max(width, height);
    if (max === null || dim > max) {
      max = dim;
    }
  }

  return max;
}

function rankByTargetSize(
  sizes: string | undefined,
  targetSize: number,
  minPreferredSize: number,
): [number, number] {
  const max = parseMaxIconSize(sizes);
  if (max === null) {
    return [1, 0];
  }
  if (max >= minPreferredSize) {
    return [0, Math.abs(max - targetSize)];
  }
  return [2, -max];
}

function compareTuples(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function isSvgCandidate(candidate: IconLinkCandidate): boolean {
  if (candidate.type?.split(";")[0]?.trim().toLowerCase() === "image/svg+xml") {
    return true;
  }
  try {
    return new URL(candidate.url).pathname.toLowerCase().endsWith(".svg");
  } catch {
    return false;
  }
}

export function parseIconLinks(
  html: string,
  baseUrl: string,
  targetOrigin: string,
): ParsedIconLinks {
  const manifestUrls: string[] = [];
  const appleTouchIcons: IconLinkCandidate[] = [];
  const favicons: IconLinkCandidate[] = [];

  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const linkTagPattern = /<link\b([^>]*)>/gi;

  let match: RegExpExecArray | null;
  while ((match = linkTagPattern.exec(withoutComments)) !== null) {
    const attrs = parseAttributes(match[1] ?? "");
    const relTokens = (attrs.rel ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    if (relTokens.length === 0) {
      continue;
    }

    const resolvedUrl = resolveSameOriginHttpsUrl(attrs.href, baseUrl, targetOrigin);
    if (!resolvedUrl) {
      continue;
    }

    if (relTokens.includes("manifest")) {
      manifestUrls.push(resolvedUrl);
      continue;
    }

    if (
      relTokens.includes("apple-touch-icon") ||
      relTokens.includes("apple-touch-icon-precomposed")
    ) {
      appleTouchIcons.push({ url: resolvedUrl, sizes: attrs.sizes, type: attrs.type });
      continue;
    }

    if (relTokens.includes("icon")) {
      favicons.push({ url: resolvedUrl, sizes: attrs.sizes, type: attrs.type });
    }
  }

  return {
    manifestUrls: dedupeUrls(manifestUrls),
    appleTouchIcons: rankAppleTouchIcons(appleTouchIcons),
    favicons: rankFavicons(favicons),
  };
}

function manifestPurposeRank(purpose: unknown): number {
  if (typeof purpose !== "string" || purpose.trim().length === 0) {
    return 0;
  }

  const tokens = purpose.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.includes("any")) {
    return 0;
  }
  if (tokens.includes("maskable")) {
    return 1;
  }
  return 2;
}

/**
 * manifest JSON から icons を抽出し、purpose="any"（未指定含む）と 192px 前後を優先して並べる。
 * maskable 専用アイコンは周囲の余白が大きく、角丸枠で縮んで見えるため後ろに回す。
 */
export function parseManifestIconCandidates(
  manifestJson: unknown,
  manifestUrl: string,
  targetOrigin: string,
): string[] {
  if (typeof manifestJson !== "object" || manifestJson === null) {
    return [];
  }

  const { icons } = manifestJson as { icons?: unknown };
  if (!Array.isArray(icons)) {
    return [];
  }

  const ranked: Array<{ url: string; score: readonly number[]; index: number }> = [];

  for (let index = 0; index < icons.length; index++) {
    const entry = icons[index];
    if (typeof entry !== "object" || entry === null) {
      continue;
    }

    const { src, sizes, purpose } = entry as {
      src?: unknown;
      sizes?: unknown;
      purpose?: unknown;
    };
    if (typeof src !== "string") {
      continue;
    }

    const url = resolveSameOriginHttpsUrl(src, manifestUrl, targetOrigin);
    if (!url) {
      continue;
    }

    const purposeRank = manifestPurposeRank(purpose);
    const [sizeGroup, sizeDistance] = rankByTargetSize(
      typeof sizes === "string" ? sizes : undefined,
      TARGET_PWA_ICON_SIZE,
      MIN_PREFERRED_SIZE,
    );
    ranked.push({ url, score: [purposeRank, sizeGroup, sizeDistance], index });
  }

  ranked.sort((a, b) => compareTuples(a.score, b.score) || a.index - b.index);
  return dedupeUrls(ranked.map((item) => item.url));
}

function rankAppleTouchIcons(icons: readonly IconLinkCandidate[]): IconLinkCandidate[] {
  return [...icons]
    .map((candidate, index) => ({
      candidate,
      score: rankByTargetSize(candidate.sizes, TARGET_APPLE_ICON_SIZE, MIN_PREFERRED_SIZE),
      index,
    }))
    .sort((a, b) => compareTuples(a.score, b.score) || a.index - b.index)
    .map((item) => item.candidate);
}

function rankFavicons(icons: readonly IconLinkCandidate[]): IconLinkCandidate[] {
  return [...icons]
    .map((candidate, index) => {
      const svgRank = isSvgCandidate(candidate) ? 0 : 1;
      const [sizeGroup, sizeDistance] = rankByTargetSize(
        candidate.sizes,
        TARGET_PWA_ICON_SIZE,
        MIN_PREFERRED_FAVICON_SIZE,
      );
      return { candidate, score: [svgRank, sizeGroup, sizeDistance], index };
    })
    .sort((a, b) => compareTuples(a.score, b.score) || a.index - b.index)
    .map((item) => item.candidate);
}

export function dedupeUrls(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const url of urls) {
    if (seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }

  return result;
}
