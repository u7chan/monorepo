/**
 * deny-all proxy (標準経路の本命境界。docs/browser.md#外部到達の境界)。
 * route は redirect 先で呼ばれないためここで止め、ループバックは `--proxy-bypass-list` でバイパスさせる。
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface DenyAllProxy {
  /** ブラウザへ渡す `--proxy-server` の値 */
  server: string;
  port: number;
  close(): Promise<void>;
}

const BLOCKED_BODY = "u7agent-browser: ループバック以外への通信は拒否します\n";

function refuseSocket(socket: Socket, onDeny: (target: string) => void, target: string): void {
  onDeny(target);
  socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
}

/**
 * 127.0.0.1 で待受する (`port` 省略時は一時ポート 0)。
 * Landlock は接続先ポートしか制限できないため、サンドボックスでは予約レンジ (ports.ts) を渡す。
 */
export async function startDenyAllProxy(
  options: { port?: number; onDeny?: (target: string) => void } = {},
): Promise<DenyAllProxy> {
  const onDeny = options.onDeny ?? (() => {});
  const denyRequest = (req: IncomingMessage, res: ServerResponse): void => {
    onDeny(req.url ?? "");
    res.writeHead(403, {
      "content-type": "text/plain; charset=utf-8",
      "content-length": Buffer.byteLength(BLOCKED_BODY),
    });
    res.end(BLOCKED_BODY);
  };
  const server = createServer(denyRequest);
  // CONNECT (https / wss) と Upgrade (ws) は HTTP のリクエストとして来ないため、別々に受ける
  server.on("connect", (req: IncomingMessage, socket: Socket) => refuseSocket(socket, onDeny, req.url ?? ""));
  server.on("upgrade", (req: IncomingMessage, socket: Socket) => refuseSocket(socket, onDeny, req.url ?? ""));
  server.on("clientError", (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("deny-all proxy のポートを取得できません");
  return {
    server: `http://127.0.0.1:${address.port}`,
    port: address.port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
