/**
 * 標準経路の外部到達ポリシー (docs/browser.md#外部到達の境界)。
 * 境界の本命は proxy (proxy.ts) で、route は redirect 先で呼ばれないためエラー説明用の 2 段目。
 */
import type { BrowserContext, Route, WebSocketRoute } from "playwright-core";

/** 許可するループバックの表記。別名 (`127.0.0.2`、`[::]` など) は proxy と route の両方で拒否される */
export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"] as const;

/** `<-loopback>` で Chromium の暗黙バイパス (localhost + link-local) を外し、許可するループバックだけを登録する */
export const PROXY_BYPASS_LIST = ["<-loopback>", ...LOOPBACK_HOSTS].join(";");

/** 外側の制約に依らず付ける起動引数。`--user-data-dir` は Playwright に管理させるので渡さない */
export const BROWSER_ARGUMENTS = [
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-breakpad",
  "--hide-scrollbars",
] as const;

export const REACH_DENIED_MESSAGE = "u7agent-browser: ループバック以外への通信は拒否します";

/**
 * ブラウザへ渡す起動引数。`onlyPort` を渡すと、ほかのループバックも含めて `127.0.0.1:<onlyPort>` 以外を通さない。
 */
export function browserArguments(proxyServer: string, onlyPort?: number): string[] {
  if (onlyPort !== undefined) {
    return [
      `--proxy-server=${proxyServer}`,
      `--proxy-bypass-list=<-loopback>;127.0.0.1:${onlyPort}`,
      // WebRTC の UDP と名前解決は proxy も Landlock も通らない
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      ...BROWSER_ARGUMENTS,
    ];
  }
  return [`--proxy-server=${proxyServer}`, `--proxy-bypass-list=${PROXY_BYPASS_LIST}`, ...BROWSER_ARGUMENTS];
}

export function isLoopbackHost(host: string): boolean {
  return (LOOPBACK_HOSTS as readonly string[]).includes(host.toLowerCase());
}

/**
 * ループバック以外への通信を拒否する。`data:` をはじめネットワーク以外の scheme は外部到達ではないため対象外。
 * 解釈できない URL は拒否側へ倒す。
 */
export function isAllowedUrl(rawUrl: string, onlyPort?: number): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return true;
  if (onlyPort !== undefined) return url.hostname === "127.0.0.1" && url.port === String(onlyPort);
  return isLoopbackHost(url.hostname);
}

function handleRequest(route: Route, onlyPort: number | undefined): Promise<void> | void {
  if (isAllowedUrl(route.request().url(), onlyPort)) return route.continue();
  return route.abort("blockedbyclient");
}

function handleWebSocket(route: WebSocketRoute, onlyPort: number | undefined): void {
  if (isAllowedUrl(route.url(), onlyPort)) {
    route.connectToServer();
    return;
  }
  // connectToServer を呼ばない場合は page 側で開いたままになるため、拒否を伝わる形で閉じる
  route.close({ code: 1008, reason: REACH_DENIED_MESSAGE });
}

/** context 単位で張る (page ごとではなく、popup を含む context 全体へ効かせる) */
export async function installReachPolicy(context: BrowserContext, onlyPort?: number): Promise<void> {
  await context.route("**", (route) => handleRequest(route, onlyPort));
  await context.routeWebSocket("**", (route) => handleWebSocket(route, onlyPort));
}
