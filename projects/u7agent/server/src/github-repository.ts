/**
 * 公開 GitHub リポジトリの確認と固定コミットの ZIP の取得。URL は検証済みの識別子から組み立て、
 * リダイレクトは追わず、資格情報は送らない。
 */
import { z } from "zod";
import { httpError } from "./errors";
import { SANDBOX_MAX_UPLOAD_BYTES } from "./sandbox/protocol";
import { isGithubCommit, isGithubName } from "./skill-source";

const API_TIMEOUT_MS = 15_000;
const ARCHIVE_TIMEOUT_MS = 60_000;

export interface GithubRepository {
  id: number;
  owner: string;
  repo: string;
  defaultBranch: string;
}

export interface GithubClient {
  repository(owner: string, repo: string, signal?: AbortSignal): Promise<GithubRepository>;
  /** 既定ブランチの先頭コミット */
  headCommit(repository: GithubRepository, signal?: AbortSignal): Promise<string>;
  archive(repository: GithubRepository, commit: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
}

const RepositorySchema = z.object({
  id: z.number().int().positive(),
  name: z.string().refine(isGithubName),
  owner: z.object({ login: z.string().refine(isGithubName) }),
  default_branch: z.string().min(1),
  private: z.boolean(),
});

function statusError(response: Response): Error {
  const { status } = response;
  if (status >= 300 && status < 400) {
    return httpError(409, "リポジトリが移動または改名されています。現在の URL を指定してください");
  }
  if (status === 404) return httpError(404, "公開リポジトリが見つかりません（非公開か、存在しません）");
  if (status === 409) return httpError(400, "コミットのないリポジトリは取り込めません");
  if (status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) {
    return httpError(429, "GitHub の利用制限に達しました。時間をおいて試してください");
  }
  return httpError(502, `GitHub から取得できませんでした（HTTP ${status}）`);
}

export function createGithubClient(fetchImpl: typeof fetch = globalThis.fetch): GithubClient {
  const get = async (url: string, accept: string, timeoutMs: number, signal?: AbortSignal): Promise<Response> => {
    const deadline = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: accept, "User-Agent": "u7agent" },
        redirect: "manual",
        credentials: "omit",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      throw deadline.aborted
        ? httpError(504, "GitHub からの取得が時間内に終わりませんでした")
        : httpError(502, "GitHub に接続できませんでした");
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw statusError(response);
    }
    return response;
  };

  return {
    async repository(owner, repo, signal) {
      const url = `https://api.github.com/repos/${owner}/${repo}`;
      const response = await get(url, "application/vnd.github+json", API_TIMEOUT_MS, signal);
      const parsed = RepositorySchema.safeParse(await response.json().catch(() => undefined));
      if (!parsed.success) throw httpError(502, "GitHub の応答が不正です");
      if (parsed.data.private) throw httpError(400, "非公開リポジトリは取り込めません");
      const { id, name, default_branch: defaultBranch } = parsed.data;
      return { id, owner: parsed.data.owner.login, repo: name, defaultBranch };
    },

    async headCommit({ owner, repo, defaultBranch }, signal) {
      const branch = defaultBranch.split("/").map(encodeURIComponent).join("/");
      const url = `https://api.github.com/repos/${owner}/${repo}/commits/${branch}`;
      const response = await get(url, "application/vnd.github.sha", API_TIMEOUT_MS, signal);
      const commit = (await response.text()).trim();
      if (!isGithubCommit(commit)) throw httpError(502, "GitHub の応答が不正です");
      return commit;
    },

    async archive({ owner, repo }, commit, signal) {
      const url = `https://codeload.github.com/${owner}/${repo}/zip/${commit}`;
      const response = await get(url, "application/zip", ARCHIVE_TIMEOUT_MS, signal);
      if (!response.body) throw httpError(502, "GitHub の応答が不正です");
      if (Number(response.headers.get("content-length")) > SANDBOX_MAX_UPLOAD_BYTES) {
        await response.body.cancel().catch(() => {});
        throw httpError(413, "リポジトリの ZIP が大きすぎます");
      }
      return response.body;
    },
  };
}
