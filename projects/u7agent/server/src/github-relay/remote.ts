/** 公開先のブランチの確認と push。push は新しいブランチの作成と、先頭を確かめたブランチへの追加だけに使う。 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { gitFailure, type GitResult, type RunGit } from "./git-runner";

export type PushOutcome =
  | { state: "created" }
  | { state: "updated" }
  /** 書き込まれていないと断定できる */
  | { state: "rejected"; reason: string }
  | { state: "unknown" };

export interface GithubRemote {
  /** ブランチの先頭。無ければ undefined */
  head(url: string, branch: string): Promise<string | undefined>;
  push(input: {
    url: string;
    repo: string;
    oid: string;
    branch: string;
    token: string;
    /** 追加するときの、今の先頭。省略すると新しいブランチを作る */
    expectedHead?: string | undefined;
  }): Promise<PushOutcome>;
}

export const HEAD_MOVED =
  "確認した後に PR のブランチが変わりました。最新を取得し、その先頭にコミットを積み直してください";

/** 応答を失ったのか、届く前に断られたのかを分ける */
export function classifyPush(
  result: Pick<GitResult, "ok" | "stdout" | "stderr" | "timedOut">,
  updating = false,
): PushOutcome {
  const status = /^([ *=!+-])\t[^\t]+\t(.*)$/m.exec(result.stdout.toString("utf8"));
  const [, flag, summary = ""] = status ?? [];
  if (flag === "*" && result.ok) return { state: "created" };
  if (flag === " " && result.ok && updating) return { state: "updated" };
  // 追加では、同じコミットが先に届いただけかもしれないので、先頭の照合に任せる
  if (flag === "=" && updating) return { state: "unknown" };
  if (flag === "=") return { state: "rejected", reason: "同じ名前のブランチがすでにあります" };
  if (flag === "!" && /^\[(?:remote )?rejected\]/.test(summary)) {
    if (/workflow/i.test(summary)) {
      return {
        state: "rejected",
        reason:
          "`.github/workflows` の変更は、この GitHub App では公開できません。コミットから外し、必要なら手動で反映してください",
      };
    }
    const existing = /stale info|already exists|fetch first|non-fast-forward/.test(summary);
    return {
      state: "rejected",
      reason: existing
        ? updating
          ? HEAD_MOVED
          : "同じ名前のブランチがすでにあります"
        : `GitHub がブランチの${updating ? "更新" : "作成"}を断りました。リポジトリの保護ルールを確認してください`,
    };
  }
  // 送信の前に行う接続と認証の失敗だけが、この文言になる
  const refusedEarly = /^fatal: (?:unable to access|Authentication failed for|could not read Username for) /m;
  if (!flag && !result.timedOut && refusedEarly.test(result.stderr)) {
    return { state: "rejected", reason: "GitHub に接続できないか、ブランチへの書き込みが許可されていません" };
  }
  return { state: "unknown" };
}

export function createGithubRemote(options: { git: RunGit; workDir: string; timeoutMs: number }): GithubRemote {
  const { git, timeoutMs } = options;
  const emptyRepo = join(options.workDir, "remote.git");
  let ready: Promise<void> | undefined;
  const prepare = async () => {
    await mkdir(emptyRepo, { recursive: true, mode: 0o700 });
    const result = await git({
      repo: emptyRepo,
      args: ["init", "--quiet", "--bare", "--template="],
      writable: emptyRepo,
    });
    if (!result.ok) throw gitFailure("作業用リポジトリの作成", result);
  };

  return {
    async head(url, branch) {
      ready ??= prepare().catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
      await ready;
      const ref = `refs/heads/${branch}`;
      const listed = await git({ repo: emptyRepo, network: true, args: ["ls-remote", "--heads", url, ref] });
      if (!listed.ok) throw gitFailure("GitHub のブランチの確認", listed);
      const lines = listed.stdout.toString("utf8").trim().split("\n");
      return lines.map((line) => line.split("\t")).find((entry) => entry[1] === ref)?.[0];
    },

    async push({ url, repo, oid, branch, token, expectedHead }) {
      const ref = `refs/heads/${branch}`;
      const result = await git({
        repo,
        network: true,
        timeoutMs,
        token,
        // 期待値が空の lease は「ブランチが存在しないこと」を GitHub 側に確かめさせる
        args: [
          "push",
          "--porcelain",
          "--no-follow-tags",
          "--recurse-submodules=no",
          `--force-with-lease=${ref}:${expectedHead ?? ""}`,
          url,
          `${oid}:${ref}`,
        ],
      });
      const outcome = classifyPush(result, expectedHead !== undefined);
      if (outcome.state === "rejected" || outcome.state === "unknown") {
        const detail = `${result.stdout.toString("utf8")}\n${result.stderr}`.trim().slice(0, 500);
        console.warn(`[u7agent-github-relay] push (${outcome.state}): ${detail}`);
      }
      return outcome;
    },
  };
}
