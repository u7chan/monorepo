import type { Container, PortMapping, DockerContainerRaw } from "../types/container";
import { deployableImageSource, isValidDeployTarget } from "../lib/image";
import { parseComposeProject, parseLinkLabels } from "./dockerLabels";

/**
 * ポート文字列をパースする
 * "0.0.0.0:3000->80/tcp, 0.0.0.0:4000->443/tcp" のような形式を解析
 */
export function parsePorts(portsStr: string): PortMapping[] {
  if (!portsStr || portsStr.trim() === "") {
    return [];
  }

  const ports: PortMapping[] = [];
  const seen = new Set<string>(); // 重複チェック用
  const portEntries = portsStr.split(", ");

  for (const entry of portEntries) {
    // 形式: 0.0.0.0:3000->80/tcp または :::3000->80/tcp または [::]:3000->80/tcp
    const match = entry.match(/^(.*?):(\d+)->(\d+)\/(tcp|udp|sctp)$/);

    if (match) {
      const [, host, publicPort, privatePort, protocol] = match;
      if (!publicPort || !privatePort || !protocol) {
        continue;
      }
      const key = `${publicPort}->${privatePort}/${protocol}`;

      // 同じpublicPort->privatePort/protocolの組み合わせが既に存在する場合はスキップ（IPv4/IPv6重複排除）
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      ports.push({
        host: host || "0.0.0.0",
        publicPort: parseInt(publicPort, 10),
        privatePort: parseInt(privatePort, 10),
        protocol: protocol,
      });
    }
  }

  return ports;
}

/**
 * コンテナ名から先頭のスラッシュを除去
 */
export function normalizeName(name: string): string {
  return name.replace(/^\//, "");
}

// portal 自身を表すイメージリポジトリ。タグやダイジェストは含めない。
const PORTAL_IMAGE_REPOSITORY = "ghcr.io/u7chan/monorepo/portal";

// docker はコンテナの HOSTNAME に短縮コンテナ ID（12 桁の hex）を入れる。
// ホスト上で bun dev しているときの HOSTNAME はマシン名なので、その形のときだけ自己判定に使う。
const CONTAINER_ID_HOSTNAME = /^[0-9a-f]{12}$/i;

/**
 * イメージ参照からタグとダイジェストを落としてリポジトリだけにする
 */
function imageRepository(image: string): string {
  const withoutDigest = image.split("@")[0] ?? "";
  const tagIndex = withoutDigest.lastIndexOf(":");
  const slashIndex = withoutDigest.lastIndexOf("/");
  return tagIndex > slashIndex ? withoutDigest.slice(0, tagIndex) : withoutDigest;
}

/**
 * portal 自身のコンテナかどうか
 *
 * Why not: ラベル（`com.docker.compose.service` など）で判定しないのは、deploy 側の
 * compose 定義を portal の都合に合わせたくないため。イメージ名と HOSTNAME だけで判定する。
 */
export function isPortalContainer(
  container: Container,
  hostname: string = process.env.HOSTNAME ?? "",
): boolean {
  if (imageRepository(container.image) === PORTAL_IMAGE_REPOSITORY) {
    return true;
  }

  return CONTAINER_ID_HOSTNAME.test(hostname) && container.id.startsWith(hostname);
}

/**
 * portal 自身を一覧から除く
 */
export function excludePortalContainers(
  containers: Container[],
  hostname: string = process.env.HOSTNAME ?? "",
): Container[] {
  return containers.filter((container) => !isPortalContainer(container, hostname));
}

/**
 * コンテナ一覧から portal 自身を取り出す。
 *
 * Why not: 最初に一致した要素だけで決めない。停止中の旧 portal コンテナが残っている環境でも、
 * 自身の HOSTNAME（コンテナ ID）に一致する個体を最優先し、次に稼働中の個体を優先する。
 */
export function findPortalContainer(
  containers: readonly Container[],
  hostname: string = process.env.HOSTNAME ?? "",
): Container | undefined {
  if (CONTAINER_ID_HOSTNAME.test(hostname)) {
    const byHostname = containers.find((container) => container.id.startsWith(hostname));
    if (byHostname) {
      return byHostname;
    }
  }

  const portals = containers.filter((container) => isPortalContainer(container, hostname));
  return portals.find((container) => container.state === "running") ?? portals[0];
}

/**
 * Dockerの生データをContainer型に変換
 */
export function parseContainer(raw: DockerContainerRaw): Container {
  const id = raw.ID || raw.Id || "";
  const name = raw.Names ? normalizeName(raw.Names) : "";
  const image = raw.Image || "";
  const state = (raw.State || "unknown") as Container["state"];
  const status = raw.Status || "";
  const ports = parsePorts(raw.Ports || "");
  const created = raw.CreatedAt || "";
  const command = raw.Command || "";
  const links = parseLinkLabels(raw.Labels);
  const deployTarget = parseComposeProject(raw.Labels);
  // 主コンテナだけを対象にする。sidecar も同じ compose project を共有するため、
  // 名前が project と一致しないコンテナには Deploy を出さない。
  const canDeploy =
    deployableImageSource(image) !== undefined &&
    deployTarget !== undefined &&
    isValidDeployTarget(deployTarget) &&
    deployTarget === name;

  return {
    id,
    name,
    image,
    state,
    status,
    ports,
    created,
    command,
    urls: links.urls,
    url: links.url,
    hidden: links.hidden,
    deployTarget,
    canDeploy,
  };
}

function parseRawContainerList(output: string): Container[] {
  const lines = output
    .trim()
    .split("\n")
    .filter((line) => line.length > 0);

  const containers: Container[] = [];

  for (const line of lines) {
    try {
      containers.push(parseContainer(JSON.parse(line) as DockerContainerRaw));
    } catch (parseError) {
      console.error("Failed to parse container JSON:", line, parseError);
    }
  }

  return containers;
}

/**
 * docker ps の JSON Lines 出力を Container に変換し、portal 自身を除く
 */
export function parseContainerList(
  output: string,
  hostname: string = process.env.HOSTNAME ?? "",
): Container[] {
  return excludePortalContainers(parseRawContainerList(output), hostname);
}

/**
 * docker ps の JSON Lines 出力から portal 自身だけを取り出す
 */
export function parsePortalContainer(
  output: string,
  hostname: string = process.env.HOSTNAME ?? "",
): Container | undefined {
  return findPortalContainer(parseRawContainerList(output), hostname);
}
