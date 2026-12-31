import { open } from "node:fs/promises";
import { GithubRelayRejection, ONE_COMMIT_HINT } from "./protocol";

const HEADER_LIMIT = 64 * 1024;
const PACK_HEADER_BYTES = 12;

export interface BundleHeader {
  commit: string;
  parent: string;
  /** pack が始まる位置 */
  packOffset: number;
  objects: number;
}

function invalid(detail: string): GithubRelayRejection {
  return new GithubRelayRejection("invalid_bundle", `bundle を読めません（${detail}）`);
}

/** git に渡す前に、ref が 1 本で前提が 1 つだけの bundle かを確かめる */
export async function readBundleHeader(path: string): Promise<BundleHeader> {
  const file = await open(path, "r");
  let head: Buffer;
  try {
    const buffer = Buffer.alloc(HEADER_LIMIT);
    const { bytesRead } = await file.read(buffer, 0, HEADER_LIMIT, 0);
    head = buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  const end = head.indexOf("\n\n");
  if (end === -1) throw invalid("ヘッダが不正です");
  const [signature, ...lines] = head.subarray(0, end).toString("utf8").split("\n");
  if (signature !== "# v2 git bundle") throw invalid("対応していない形式です");

  const prerequisites: string[] = [];
  const refs: string[] = [];
  for (const line of lines) {
    const match = /^(-?)([0-9a-f]{40})(?: (.*))?$/.exec(line);
    if (!match) throw invalid("ヘッダが不正です");
    if (!match[1] && match[3] !== "HEAD") throw invalid("ref は HEAD だけにしてください");
    (match[1] ? prerequisites : refs).push(match[2]!);
  }
  if (refs.length !== 1) throw invalid("ref は HEAD の 1 本だけにしてください");
  if (prerequisites.length !== 1) {
    throw new GithubRelayRejection("not_one_commit", `コミットの親が 1 つに決まりません。${ONE_COMMIT_HINT}`);
  }

  const packOffset = end + 2;
  const pack = head.subarray(packOffset, packOffset + PACK_HEADER_BYTES);
  if (pack.length < PACK_HEADER_BYTES || pack.toString("latin1", 0, 4) !== "PACK") throw invalid("中身がありません");
  return { commit: refs[0]!, parent: prerequisites[0]!, packOffset, objects: pack.readUInt32BE(8) };
}
