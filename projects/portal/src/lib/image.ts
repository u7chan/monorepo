// イメージ参照の解析。タグ切り替えの対象を monorepo の GHCR イメージと、
// リリースからタグを取得できる外部イメージに限定するため、判定を 1 箇所にまとめる。

import type { ImageTagOption } from "../types/container";

const MONOREPO_IMAGE_PREFIX = "ghcr.io/u7chan/monorepo/";
// 第三者のイメージは、タグ体系と安定版の見分け方を把握しているものだけを明示的に許可する。
const EXTERNAL_RELEASE_REPOSITORIES: ReadonlyMap<string, string> = new Map([
  ["ghcr.io/amir20/dozzle", "amir20/dozzle"],
  ["ghcr.io/berriai/litellm", "BerriAI/litellm"],
]);
const PROJECT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const STABLE_SEMVER_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;
const DEPLOY_TARGET_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export type ImageSource =
  | { kind: "monorepo"; project: string }
  | { kind: "github-release"; repository: string };

export interface ImageReference {
  repository: string;
  tag?: string;
}

/**
 * "registry/repo:tag" / "registry/repo@sha256:..." / "repo" を分解する。
 * レジストリのポートとタグのコロンを区別するため、最後の "/" より後ろだけを見る。
 */
export function parseImageReference(image: string): ImageReference {
  const withoutDigest = image.split("@")[0] ?? "";
  const slash = withoutDigest.lastIndexOf("/");
  const colon = withoutDigest.lastIndexOf(":");

  if (colon > slash) {
    return {
      repository: withoutDigest.slice(0, colon),
      tag: withoutDigest.slice(colon + 1),
    };
  }

  return { repository: withoutDigest };
}

/**
 * digest を固定しているか。タグを併記していても (repo:tag@sha256:...)、
 * 動いているのは digest が指すビルドで、タグのビルドとは限らない。
 */
export function hasImageDigest(image: string): boolean {
  return image.includes("@");
}

export interface ImageDisplay {
  /** レジストリと名前空間。"ghcr.io/u7chan/monorepo/" のように末尾の "/" まで含む。無ければ空文字 */
  prefix: string;
  /** 最後のパス要素 (プロジェクト名) */
  name: string;
  /** ":latest" や "@sha256:0f4e2c9b1d7a" のように名前の後ろへ付く識別子。無ければ空文字 */
  version: string;
}

const DIGEST_PREVIEW_LENGTH = 12;

/**
 * 表示用に、プレフィックス・名前・識別子 (タグ / 短縮ダイジェスト) へ分ける。
 * 長いイメージ名を省略するとき、プレフィックスから先に省略して、名前と識別子を残すため。
 * 末尾を単純に切ると、いちばん知りたい「どのタグか」から先に消える。
 */
export function describeImage(image: string): ImageDisplay {
  const { repository, tag } = parseImageReference(image);
  const digestStart = image.indexOf("@");
  const digest = digestStart === -1 ? undefined : image.slice(digestStart + 1);
  const nameStart = repository.lastIndexOf("/") + 1;

  return {
    prefix: repository.slice(0, nameStart),
    name: repository.slice(nameStart),
    version: `${tag ? `:${tag}` : ""}${digest ? `@${shortenDigest(digest)}` : ""}`,
  };
}

function shortenDigest(digest: string): string {
  const separator = digest.indexOf(":");
  const algorithm = separator === -1 ? "" : digest.slice(0, separator + 1);
  const hash = separator === -1 ? digest : digest.slice(separator + 1);

  return `${algorithm}${hash.slice(0, DIGEST_PREVIEW_LENGTH)}`;
}

/**
 * monorepo の CD がビルドする GHCR イメージだけを対象にする。
 * Docker Hub や第三者の GHCR は、タグの意味と更新方針を portal が知らないため
 * 切り替え対象にしない。
 */
export function monorepoProject(image: string): string | undefined {
  const { repository } = parseImageReference(image);
  if (!repository.startsWith(MONOREPO_IMAGE_PREFIX)) {
    return undefined;
  }

  const project = repository.slice(MONOREPO_IMAGE_PREFIX.length);
  return PROJECT_PATTERN.test(project) ? project : undefined;
}

/**
 * portal からタグ切り替えできるイメージの取得元を返す。
 * 未対応の Docker Hub や第三者の GHCR はタグの意味と更新方針を知らないため対象外にする。
 */
export function deployableImageSource(image: string): ImageSource | undefined {
  const project = monorepoProject(image);
  if (project) {
    return { kind: "monorepo", project };
  }

  const { repository } = parseImageReference(image);
  const releaseRepo = EXTERNAL_RELEASE_REPOSITORIES.get(repository);
  if (releaseRepo) {
    return { kind: "github-release", repository: releaseRepo };
  }

  return undefined;
}

export function imageSourceKey(source: ImageSource): string {
  return source.kind === "monorepo"
    ? `monorepo:${source.project}`
    : `github-release:${source.repository}`;
}

export type StableSemver = readonly [number, number, number];

/**
 * 安定版リリースの semver タグ（v1.2.3）を数値タプルへ分解する。
 * プレリリース（-rc / -dev）や可変タグは対象にしない。
 */
export function parseStableSemver(tag: string): StableSemver | undefined {
  const match = STABLE_SEMVER_PATTERN.exec(tag);
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: StableSemver, b: StableSemver): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

/**
 * Docker のタグ名として受け付けられる形式か。
 * workflow_dispatch の inputs へ渡す前にここで弾き、余計な文字を混ぜない。
 */
export function isValidImageTag(tag: string): boolean {
  return TAG_PATTERN.test(tag);
}

/**
 * デプロイに渡せるタグか。latest は可変で、require_image_tag の target が
 * 拒否するため、選択肢にも送信にも使わない。
 */
export function isDeployableImageTag(tag: string): boolean {
  return isValidImageTag(tag) && tag !== "latest";
}

function builtAt(createdAt: string | undefined): number | undefined {
  return createdAt ? parseTimestamp(createdAt) : undefined;
}

// GitHub Packages の created_at は UTC の ISO 8601。Date.parse だけでは
// 2 月 30 日のような存在しない暦日を補正してしまうため、書かれた構成要素と
// UTC へ戻した値が一致するときだけ受け付ける。
const TIMESTAMP_PATTERN =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?Z$/;

function parseTimestamp(createdAt: string): number | undefined {
  const groups = TIMESTAMP_PATTERN.exec(createdAt)?.groups;
  if (!groups) {
    return undefined;
  }

  const time = Date.parse(createdAt);
  if (Number.isNaN(time)) {
    return undefined;
  }

  const date = new Date(time);
  if (
    date.getUTCFullYear() !== Number(groups.year) ||
    date.getUTCMonth() !== Number(groups.month) - 1 ||
    date.getUTCDate() !== Number(groups.day) ||
    date.getUTCHours() !== Number(groups.hour) ||
    date.getUTCMinutes() !== Number(groups.minute) ||
    date.getUTCSeconds() !== Number(groups.second)
  ) {
    return undefined;
  }

  return time;
}

function tagBuiltAt(tags: readonly ImageTagOption[], tag: string): number | undefined {
  return builtAt(tags.find((option) => option.tag === tag)?.createdAt);
}

function newestSemverTag(
  tags: readonly ImageTagOption[],
  floor?: StableSemver,
): ImageTagOption | undefined {
  let newest: ImageTagOption | undefined;
  let newestVersion = floor;

  for (const option of tags) {
    const version = parseStableSemver(option.tag);
    if (!version) {
      continue;
    }
    if (!newestVersion || compareSemver(version, newestVersion) > 0) {
      newest = option;
      newestVersion = version;
    }
  }

  return newest;
}

/**
 * 稼働中のタグより後にビルドされたタグのうち、最新のものを返す。
 *
 * Why not: 現在のタグが一覧に無いときは、この関数では比較しない。latest やダイジェスト
 * 参照はどのビルドが動いているかを portal が知らないため、「新着」と断定できない。
 * 世代の保持で消えたタグを古いと扱えるかは、一覧の鮮度に依るので呼び出し側で決める。
 * 同じビルドの sha-* と manual-* は createdAt が同じなので、新着にはしない。
 * 安定版 semver（vX.Y.Z）は公開日時ではなくバージョンで比較する。古い系統への
 * バックポートが最新系統より後に公開されても、ダウングレードを新着扱いしないため。
 */
export function findNewerImageTag(
  tags: readonly ImageTagOption[],
  currentTag: string,
): ImageTagOption | undefined {
  const currentSemver = parseStableSemver(currentTag);
  if (currentSemver) {
    return newestSemverTag(tags, currentSemver);
  }

  const current = tagBuiltAt(tags, currentTag);
  if (current === undefined) {
    return undefined;
  }

  return newestImageTagBuiltAfter(tags, current);
}

/**
 * 一覧に残っている中で最も新しいビルドのタグ。日時を解析できるタグが無ければ undefined。
 * 現在のタグが世代の保持で一覧から消えたとき、残っているどのタグより古いと扱うために使う。
 */
export function findNewestImageTag(tags: readonly ImageTagOption[]): ImageTagOption | undefined {
  if (tags.length > 0 && tags.every((option) => parseStableSemver(option.tag) !== undefined)) {
    return newestSemverTag(tags);
  }

  return newestImageTagBuiltAfter(tags, Number.NEGATIVE_INFINITY);
}

function newestImageTagBuiltAfter(
  tags: readonly ImageTagOption[],
  threshold: number,
): ImageTagOption | undefined {
  let newest: ImageTagOption | undefined;
  let newestTime = threshold;

  for (const option of tags) {
    const time = builtAt(option.createdAt);
    if (time !== undefined && time > newestTime) {
      newest = option;
      newestTime = time;
    }
  }

  return newest;
}

/**
 * 選択したタグが current より前のビルドか。
 *
 * 確認は操作ミスへのガードレールなので、比較できないときは出さない。
 * 誤爆すると確認自体が読み飛ばされ、本来止めたい切り替えも素通りする。
 * createdAt が同じ sha-* と manual-* は同じビルドなので、切り替えても対象外。
 * 安定版 semver 同士は公開日時ではなくバージョンで比較し、古い系統の新しい
 * バックポートへの切り替えもロールバック確認の対象にする。
 */
export function isOlderImageTag(
  tags: readonly ImageTagOption[],
  currentTag: string,
  selectedTag: string,
): boolean {
  const currentSemver = parseStableSemver(currentTag);
  const selectedSemver = parseStableSemver(selectedTag);
  if (currentSemver && selectedSemver) {
    return compareSemver(selectedSemver, currentSemver) < 0;
  }

  const current = tagBuiltAt(tags, currentTag);
  const selected = tagBuiltAt(tags, selectedTag);

  if (current === undefined || selected === undefined) {
    return false;
  }

  return selected < current;
}

/**
 * compose project 名として受け付けられる形式か。
 * deploy target は workflow 側でも targets.json と照合されるが、ここでも
 * GitHub へ渡す前に形を限定する。
 */
export function isValidDeployTarget(target: string): boolean {
  return DEPLOY_TARGET_PATTERN.test(target);
}
