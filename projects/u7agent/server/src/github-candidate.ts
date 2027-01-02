/**
 * 会話のコミットを bundle にしてサンドボックスから受け取り、GitHub 中継で公開する候補にする。
 * git はエージェントの bash と同じ制限で動かす。結果は未信頼として扱い、検査は中継が行う。
 */
import { randomUUID } from "node:crypto";
import { httpError } from "./errors";
import { maskText, toLf } from "./github-diff-mask";
import type { GithubRelayClient } from "./github-relay/client";
import {
  GITHUB_RELAY_LIMITS,
  GithubRelayRejection,
  ONE_COMMIT_HINT,
  PUSH_COMMIT_HINT,
  type GithubCandidate,
  type GithubCandidateCreated,
  type GithubPublication,
} from "./github-relay/protocol";
import type { SecretMasker } from "./redact";
import type { SandboxToolClient } from "./sandbox/client";
import { isGithubName } from "./skill-source";

const BUNDLE_NAME = "change.bundle";
const SCRIPT_TIMEOUT_SECONDS = 120;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const RESULT_PREFIX = "u7agent-bundle:";

export type GithubCandidateSandbox = Pick<SandboxToolClient, "execute" | "downloadEntry" | "deleteDirectory">;

export interface PrepareGithubCandidateInput {
  sandbox: GithubCandidateSandbox;
  relay: GithubRelayClient;
  masker: SecretMasker;
  /** 会話の作業フォルダ (root 相対) */
  cwd: string;
  /** 作業フォルダからのリポジトリの相対パス */
  directory: string;
  base?: string | undefined;
  /** コミットを追加する、作成済みの PR の番号 */
  pullRequest?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface PreparedGithubCandidate {
  candidate: GithubCandidate;
  /** コミットに含まれない変更が残っている */
  uncommittedChanges: boolean;
}

const SANDBOX_REJECTIONS: Record<string, string> = {
  not_repository:
    "指定したフォルダは、作業フォルダ内の git リポジトリではありません。clone したフォルダを指定してください",
  in_progress: "マージやリベースなどの途中です。完了するか中止してから呼んでください",
  no_commit: "公開するコミットがありません。変更を commit してから呼んでください",
  merge_commit: `マージコミットは扱えません。${ONE_COMMIT_HINT}`,
  multiple_commits: `まだ GitHub にないコミットが複数あります。${ONE_COMMIT_HINT}`,
  status_failed: "未コミットの変更を確認できませんでした。`git status` が成功する状態にしてから呼んでください",
  bundle_failed:
    "コミットを取り出せませんでした。`--filter` 付きで clone した場合は、`--filter` なしで clone し直してください",
  too_large: `コミットが大きすぎます（${GITHUB_RELAY_LIMITS.bundleBytes / 1024 ** 2} MiB まで）。PR を分けてください`,
};

const PUSH_REJECTIONS: Record<string, string> = {
  ...SANDBOX_REJECTIONS,
  merge_commit: `マージコミットは扱えません。${PUSH_COMMIT_HINT}`,
  multiple_commits: PUSH_COMMIT_HINT,
};

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** 追加では、作成時のコミットが手元で「GitHub にない」ように見えるため、件数を数えず親の照合を中継に任せる */
function bundleScript(directory: string, tempDir: string, updating: boolean): string {
  return `
export GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1 GIT_OPTIONAL_LOCKS=0
say() { printf '${RESULT_PREFIX}%s=%s\\n' "$1" "$2"; }
reject() { say error "$1"; exit 0; }
root=$(pwd -P)
cd -- ${shellQuote(directory)} 2>/dev/null || reject not_repository
top=$(git rev-parse --show-toplevel 2>/dev/null) || reject not_repository
case "$top/" in "$root"/*) ;; *) reject not_repository ;; esac
cd -- "$top" || reject not_repository
for name in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
  if [ -e "$(git rev-parse --git-path "$name" 2>/dev/null)" ]; then reject in_progress; fi
done
git rev-parse --verify --quiet 'HEAD^{commit}' >/dev/null 2>&1 || reject no_commit
if [ -n "$(git for-each-ref --count=1 refs/remotes/origin 2>/dev/null)" ]; then
  ahead=$(git rev-list --count HEAD --not --remotes=origin 2>/dev/null)
  if [ "$ahead" = 0 ]; then reject no_commit; fi
${updating ? "" : '  if [ "$ahead" != 1 ]; then reject multiple_commits; fi\n'}fi
set -- $(git rev-list --parents -n 1 HEAD 2>/dev/null)
if [ $# -gt 2 ]; then reject merge_commit; fi
if [ $# -lt 2 ]; then reject multiple_commits; fi
say origin "$(git config --get remote.origin.url 2>/dev/null | base64 -w 0)"
changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none 2>/dev/null) || reject status_failed
if [ -n "$changes" ]; then say dirty 1; fi
mkdir -- "$root/"${shellQuote(tempDir)} || reject bundle_failed
file="$root/"${shellQuote(`${tempDir}/${BUNDLE_NAME}`)}
git bundle create --quiet "$file" HEAD '^HEAD^' >/dev/null 2>&1 || reject bundle_failed
if [ "$(wc -c < "$file")" -gt ${GITHUB_RELAY_LIMITS.bundleBytes} ]; then reject too_large; fi
say ok 1
`;
}

function parseScriptOutput(content: unknown): Map<string, string> {
  const texts = Array.isArray(content) ? content.map((part) => String((part as { text?: unknown }).text ?? "")) : [];
  const values = new Map<string, string>();
  for (const line of texts.join("\n").split("\n")) {
    if (!line.startsWith(RESULT_PREFIX)) continue;
    const entry = line.slice(RESULT_PREFIX.length);
    const separator = entry.indexOf("=");
    values.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return values;
}

/** `origin` の URL。認証情報が入り得るため、受け付けないときも値はエラーに載せない */
export function parseGithubRemote(url: string): { owner: string; repo: string } | undefined {
  const match = /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
    url.trim(),
  );
  const [owner, repo] = [match?.[1] ?? "", match?.[2] ?? ""];
  return isGithubName(owner) && isGithubName(repo) ? { owner, repo } : undefined;
}

/** 伏せ字で表示される値が、原文のまま公開されるのを防ぐ */
export function includesRegisteredSecret(texts: readonly string[], masker: SecretMasker): boolean {
  return texts.some((text) => maskText(text, masker) !== toLf(text));
}

function containsRegisteredSecret({ candidate, contents }: GithubCandidateCreated, masker: SecretMasker): boolean {
  const { commit, files, diff } = candidate;
  const people = [commit.author, commit.committer].flatMap((person) => [person.name, person.email]);
  // 複数行の値は差分の行頭記号や削除行で分断されるため、変更後の本文でも照合する
  const texts = [commit.message, diff, ...people, ...files.map((file) => file.path), ...contents];
  return includesRegisteredSecret(texts, masker);
}

/** 候補に PR の題名と本文を加えて固定する。登録済みの秘密値は中継へ渡さず、ここで照合する */
export async function prepareGithubPublication(input: {
  relay: GithubRelayClient;
  masker: SecretMasker;
  candidateId: string;
  title: string;
  body: string;
}): Promise<GithubPublication> {
  const { relay, masker, candidateId, title, body } = input;
  if (includesRegisteredSecret([title, body], masker)) {
    throw new GithubRelayRejection(
      "secret",
      "u7agent に登録した秘密情報が、PR の題名か本文に含まれています。取り除いてください",
    );
  }
  return relay.preparePublication({ candidateId, title, body });
}

export async function prepareGithubCandidate(input: PrepareGithubCandidateInput): Promise<PreparedGithubCandidate> {
  const { sandbox, relay, cwd, signal } = input;
  if (input.directory.includes("\0")) throw httpError(400, "リポジトリのフォルダの指定が不正です");
  const updating = input.pullRequest !== undefined;
  const rejections = updating ? PUSH_REJECTIONS : SANDBOX_REJECTIONS;
  const tempDir = `.u7agent-bundle-${randomUUID()}`;
  const tempPath = [cwd.replace(/\/+$/, ""), tempDir].filter((part) => part !== "" && part !== ".").join("/");

  try {
    const result = await sandbox.execute("bash", {
      params: { command: bundleScript(input.directory || ".", tempDir, updating), timeout: SCRIPT_TIMEOUT_SECONDS },
      cwd,
      networkAccess: false,
      signal,
    });
    const values = parseScriptOutput(result.content);
    const failure = values.get("error");
    if (failure !== undefined || !values.has("ok")) {
      const code = failure !== undefined && Object.hasOwn(rejections, failure) ? failure : "bundle_failed";
      throw new GithubRelayRejection(code, rejections[code]!);
    }
    const target = parseGithubRemote(Buffer.from(values.get("origin") ?? "", "base64").toString("utf8"));
    if (!target) {
      throw new GithubRelayRejection(
        "origin",
        "origin が GitHub のリポジトリを指していません。`https://github.com/<owner>/<repo>` を認証情報なしで設定してください",
      );
    }

    const bundle = await sandbox.downloadEntry(`${tempPath}/${BUNDLE_NAME}`, [], {
      noFollowParents: true,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      signal,
    });
    if (!bundle.body) throw httpError(502, "サンドボックスから bundle を受け取れませんでした");
    const created = await relay.createCandidate({
      ...target,
      base: input.base,
      pullRequest: input.pullRequest,
      bundle: bundle.body,
      signal,
    });
    const { candidate } = created;
    if (containsRegisteredSecret(created, input.masker)) {
      await relay.deleteCandidate(candidate.id).catch(() => {});
      throw new GithubRelayRejection(
        "secret",
        "u7agent に登録した秘密情報が、コミットの差分かメッセージに含まれています。取り除いてコミットし直してください",
      );
    }
    return { candidate, uncommittedChanges: values.has("dirty") };
  } catch (error) {
    if (!(error instanceof GithubRelayRejection)) throw error;
    // 理由に含むファイル名に、登録済みの秘密値が入っていることがある
    throw new GithubRelayRejection(error.code, input.masker.mask(error.message));
  } finally {
    // 中断されたときも消す。まだ作っていなければ 404 になる
    await sandbox.deleteDirectory(tempPath, { noFollowParents: true, timeoutMs: DOWNLOAD_TIMEOUT_MS }).catch(() => {});
  }
}
