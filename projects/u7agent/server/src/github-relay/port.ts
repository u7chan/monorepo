import { LANDLOCK_ALLOWED_PORTS } from "../sandbox/landlock";
import { GITHUB_RELAY_DEFAULT_PORT } from "./protocol";

/** サンドボックスの bash は許可ポートなら全宛先へ接続できるため、そこでは待ち受けない */
export function resolveGithubRelayPort(raw: string | undefined): number {
  const port = raw?.trim() ? Number(raw) : GITHUB_RELAY_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("GITHUB_RELAY_PORT が不正です");
  const reachable = LANDLOCK_ALLOWED_PORTS.split(",").some((entry) => {
    const [from, to = from] = entry.split("-").map(Number);
    return port >= from! && port <= to!;
  });
  if (reachable) throw new Error(`GITHUB_RELAY_PORT=${port} はサンドボックスの bash から届くため使えません`);
  return port;
}
