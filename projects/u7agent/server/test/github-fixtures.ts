/**
 * GitHub の固定コミット ZIP (単一の共通ルート + ディレクトリエントリ) と、api.github.com / codeload の
 * 応答を通信せずに再現する。
 */
import { buildZip, type ZipFixtureEntry } from "./zip-fixtures";

export type RepositoryFile = string | Omit<ZipFixtureEntry, "name">;

export const SYMLINK_ATTRIBUTES = (0o120777 << 16) >>> 0;

export function skillText(name: string, body = "本文\n", description = `${name} の説明`): string {
  return `---\nname: ${name}\ndescription: "${description}"\n---\n${body}`;
}

/** `files` はリポジトリ直下からの相対パス */
export function repositoryZip(files: Record<string, RepositoryFile>, root = "repo-0123456"): Buffer<ArrayBuffer> {
  const directories = new Set([`${root}/`]);
  const entries: ZipFixtureEntry[] = [];
  for (const [path, file] of Object.entries(files)) {
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      directories.add(`${root}/${segments.slice(0, depth).join("/")}/`);
    }
    const options = typeof file === "string" ? { data: file } : file;
    entries.push({ name: `${root}/${path}`, ...options });
  }
  return buildZip([...[...directories].sort().map((name) => ({ name })), ...entries]);
}

export interface FakeRepository {
  id: number;
  owner: string;
  repo: string;
  private?: boolean;
  /** 既定ブランチの先頭 */
  head: string;
  archives: Record<string, Buffer<ArrayBuffer>>;
}

export interface FakeGithubRequest {
  url: string;
  headers: Headers;
  redirect: RequestInit["redirect"];
}

/** `repositories` はテストが途中で書き換えて、上流の更新や削除を表す */
export function fakeGithub(repositories: FakeRepository[]) {
  const requests: FakeGithubRequest[] = [];
  /** URL を含む要求だけ、指定した status で失敗させる */
  const failures = new Map<string, number>();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect });
    for (const [fragment, status] of failures) {
      if (url.includes(fragment)) return new Response("failed", { status });
    }
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").slice(1);
    const [owner, repo] = parsed.host === "api.github.com" ? segments.slice(1) : segments;
    const repository = repositories.find((item) => item.owner === owner && item.repo === repo);
    if (!repository) return new Response("Not Found", { status: 404 });
    if (parsed.host === "codeload.github.com") {
      const archive = repository.archives[segments[3] ?? ""];
      return archive ? new Response(archive) : new Response("Not Found", { status: 404 });
    }
    if (segments[3] === "commits") return new Response(repository.head);
    return Response.json({
      id: repository.id,
      name: repository.repo,
      owner: { login: repository.owner },
      default_branch: "main",
      private: repository.private ?? false,
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, requests, failures };
}
