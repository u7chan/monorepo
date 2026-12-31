/**
 * 中継の git 実行。未信頼のオブジェクトを読むため、環境を継承せず、Landlock で読み書きの範囲と通信先を絞る。
 * 親の `/proc/<pid>/environ` も鍵のファイルも読めないので、中継が持つ秘密値はここから届かない。
 */
import { execFile, spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { httpError } from "../errors";
import { LANDLOCK_PROBE_TIMEOUT_MS, landlockRulesEnv, resolveLandlockWrapper } from "../sandbox/landlock";
import {
  killProcessTree,
  resolveTrustedExecutable,
  RUNTIME_PROBE_PATH_DIRS,
  runtimeProbeEnv,
} from "../sandbox/runtime-info";

const STDERR_LIMIT = 8 * 1024;
const DEFAULT_OUTPUT_LIMIT = 1024 * 1024;

/** git の実行、名前解決、TLS に要るものだけを挙げる。`/etc` や `/run` の全体は秘密値を含み得る */
export const GIT_SYSTEM_READ_ROOTS: readonly string[] = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/dev/null",
  "/dev/urandom",
  "/etc/ld.so.cache",
  "/etc/ssl",
  "/etc/pki",
  "/etc/ca-certificates",
  "/etc/resolv.conf",
  "/etc/hosts",
  "/etc/host.conf",
  "/etc/nsswitch.conf",
  "/etc/gai.conf",
  "/etc/services",
];

export interface GitRunnerOptions {
  /** システムのファイルのほかに読んでよい場所 */
  readable: readonly string[];
  gitPath?: string | undefined;
  landlockExec?: string | undefined;
  /** テストだけが `file` を渡す */
  allowProtocol?: string | undefined;
  memoryBytes: number;
  fileBytes: number;
  timeoutMs: number;
}

export interface GitRun {
  repo: string;
  args: readonly string[];
  /** 書いてよいディレクトリ。省略は書き込みなし */
  writable?: string;
  /** 443 だけを開く。省略は通信なし */
  network?: boolean;
  /** github.com への認証に使う installation access token */
  token?: string;
  stdin?: Buffer | Readable;
  maxOutputBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
}

export interface GitResult {
  ok: boolean;
  stdout: Buffer;
  stderr: string;
  overflow: boolean;
  timedOut: boolean;
}

export type RunGit = (run: GitRun) => Promise<GitResult>;

const FIXED_CONFIG = [
  "core.hooksPath=/dev/null",
  "core.quotePath=false",
  "core.packedGitWindowSize=32m",
  "core.packedGitLimit=256m",
  "pack.threads=1",
  "gc.auto=0",
  "maintenance.auto=false",
  "credential.helper=",
  "http.followRedirects=false",
].flatMap((entry) => ["-c", entry]);

// メモリとファイルサイズの上限を付けてから git に置き換わる
const LIMITED_EXEC = 'ulimit -c 0 && ulimit -v "$1" && ulimit -f "$2" && shift 2 && exec "$@"';

/** どの環境にもあり、誰でも読めて、`GIT_SYSTEM_READ_ROOTS` に含まれないファイル */
const READ_PROBE_PATH = "/etc/passwd";

/** 読み取りの制限に対応しない古いラッパーは設定を黙って無視するため、実際に読めないことを確かめる */
export function restrictsReads(landlockExec: string): Promise<boolean> {
  const shell = resolveTrustedExecutable("bash", RUNTIME_PROBE_PATH_DIRS);
  if (!shell) return Promise.resolve(false);
  const script = 'echo ready; read -r _ < "$1" && echo leaked; exit 0';
  return new Promise((resolve) => {
    execFile(
      landlockExec,
      ["--norc", "-c", script, "probe", READ_PROBE_PATH],
      {
        cwd: "/",
        timeout: LANDLOCK_PROBE_TIMEOUT_MS,
        env: {
          ...runtimeProbeEnv(RUNTIME_PROBE_PATH_DIRS),
          ...landlockRulesEnv({ shell, roots: [], readRoots: GIT_SYSTEM_READ_ROOTS, allowedPorts: "" }),
        },
      },
      (error, stdout) => resolve(!error && stdout === "ready\n"),
    );
  });
}

/** 引数は他のプロセスから読めるため、環境変数で渡す */
function githubAuthEnv(token: string): NodeJS.ProcessEnv {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

export function createGitRunner(options: GitRunnerOptions): RunGit {
  const gitPath = options.gitPath ?? resolveTrustedExecutable("git", RUNTIME_PROBE_PATH_DIRS);
  const shell = resolveTrustedExecutable("bash", RUNTIME_PROBE_PATH_DIRS);
  const landlockExec = options.landlockExec ?? resolveLandlockWrapper();
  if (!gitPath || !shell || !landlockExec) {
    throw new Error("GitHub 中継には git、bash、u7agent-landlock が必要です");
  }
  const kib = (bytes: number) => String(Math.floor(bytes / 1024));

  return (run) =>
    new Promise((resolve, reject) => {
      if (run.signal?.aborted) return reject(httpError(499, "中断されました"));
      const child = spawn(
        landlockExec,
        [
          // 標準入力がソケットだと、bash は -c でも /etc/bash.bashrc を読む
          "--norc",
          "-c",
          LIMITED_EXEC,
          "git",
          kib(options.memoryBytes),
          kib(options.fileBytes),
          gitPath,
          ...FIXED_CONFIG,
          `--git-dir=${run.repo}`,
          ...run.args,
        ],
        {
          cwd: "/",
          detached: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...runtimeProbeEnv(RUNTIME_PROBE_PATH_DIRS),
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_ATTR_NOSYSTEM: "1",
            GIT_NO_REPLACE_OBJECTS: "1",
            GIT_TERMINAL_PROMPT: "0",
            GIT_ALLOW_PROTOCOL: options.allowProtocol ?? "https",
            ...(run.token === undefined ? {} : githubAuthEnv(run.token)),
            ...landlockRulesEnv({
              shell,
              roots: [{ path: "/dev/null" }, ...(run.writable ? [{ path: run.writable }] : [])],
              readRoots: [...GIT_SYSTEM_READ_ROOTS, ...options.readable],
              allowedPorts: run.network ? "443" : "",
            }),
          },
        },
      );

      const maxOutputBytes = run.maxOutputBytes ?? DEFAULT_OUTPUT_LIMIT;
      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = "";
      let overflow = false;
      let timedOut = false;
      let spawnError: Error | undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, run.timeoutMs ?? options.timeoutMs);
      const onAbort = () => killProcessTree(child);
      run.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.on("data", (chunk: Buffer) => {
        if (overflow) return;
        size += chunk.byteLength;
        if (size > maxOutputBytes) {
          overflow = true;
          killProcessTree(child);
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < STDERR_LIMIT) stderr += chunk.toString("utf8").slice(0, STDERR_LIMIT);
      });
      child.on("error", (error) => {
        spawnError = error;
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        run.signal?.removeEventListener("abort", onAbort);
        if (run.signal?.aborted) return reject(httpError(499, "中断されました"));
        if (spawnError) return reject(spawnError);
        resolve({
          ok: code === 0 && !overflow && !timedOut,
          stdout: Buffer.concat(chunks),
          stderr,
          overflow,
          timedOut,
        });
      });

      // 読み切る前に git が終わると EPIPE になる。成否は終了コードで判定する
      child.stdin.on("error", () => {});
      if (run.stdin === undefined || Buffer.isBuffer(run.stdin)) {
        child.stdin.end(run.stdin);
      } else {
        run.stdin.on("error", () => killProcessTree(child));
        run.stdin.pipe(child.stdin);
      }
    });
}

/** 中継自身の都合で失敗したときの例外。git の文言はサーバーのログにだけ残す */
export function gitFailure(action: string, result: GitResult): Error {
  console.warn(`[u7agent-github-relay] ${action}: ${result.stderr.trim().slice(0, 500)}`);
  return result.timedOut
    ? httpError(504, `${action}が時間内に終わりませんでした`)
    : httpError(502, `${action}に失敗しました`);
}
