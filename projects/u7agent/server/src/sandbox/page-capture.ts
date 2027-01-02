/**
 * 共有する成果物の撮影 (docs/browser.md#共有物の撮影)。受け取った ZIP を展開し、Landlock で絞った子プロセスに撮らせる。
 * 展開先は bash の書き込み許可 root の外に置き、撮影中に会話から差し替えられないようにする。
 */
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  CAPTURE_DEADLINE_MS,
  CAPTURE_MAX_IMAGE_BYTES,
  type CaptureFailure,
  type CaptureOutput,
} from "../browser/capture-protocol";
import { resolveBrowsersPath } from "../browser/environment";
import { BROWSER_PORT_RANGE_END, BROWSER_PORT_RANGE_START } from "../browser/limits";
import { BROWSER_TEMP_ROOT, cleanupStaleCallDirs, createCallDirs } from "../browser/temp";
import { httpError } from "../errors";
import type { ArchiveLimits } from "./archive";
import { landlockRulesEnv, resolveLandlockWrapper } from "./landlock";
import { killProcessTree, resolveTrustedExecutable, RUNTIME_PROBE_PATH_DIRS, runtimeProbeEnv } from "./runtime-info";
import { extractZipEntry, readZipArchive } from "./zip-read";

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CAPTURE_ENTRY = join(SERVER_ROOT, "src/browser/capture.ts");

/** 子プロセスが自分で期限を守れないときに止める */
const KILL_AFTER_MS = CAPTURE_DEADLINE_MS + 10_000;
const MAX_OUTPUT_BYTES = Math.ceil((CAPTURE_MAX_IMAGE_BYTES * 4) / 3) + 1024;
const STDERR_LIMIT = 2_000;

const FAILURES: Record<CaptureFailure, { status: number; message: string }> = {
  busy: { status: 429, message: "ブラウザの同時実行の上限に達しています" },
  timeout: { status: 504, message: "撮影が時間内に終わりませんでした" },
  left_site: { status: 422, message: "ページが別の場所へ移動しました" },
  unrestricted: { status: 503, message: "撮影プロセスの隔離を確かめられませんでした" },
  failed: { status: 502, message: "ページを撮影できませんでした" },
};

function captureError(failure: CaptureFailure): Error {
  return httpError(FAILURES[failure].status, FAILURES[failure].message);
}

export interface PageCaptureOptions {
  limits: ArchiveLimits;
  homeDir?: string | undefined;
  resolveLandlockExec?: (() => string | undefined) | undefined;
}

export interface PageCapture {
  image: Buffer;
  externalBlocked: boolean;
}

/** 1 件ずつ撮る。待たせずに断り、呼び出し側が再試行を決める */
export function createPageCapture(options: PageCaptureOptions) {
  let running = false;
  const root = join(options.homeDir ?? homedir(), ".local", "state", "u7agent", "page-capture");

  return async (body: ReadableStream<Uint8Array> | null, signal: AbortSignal): Promise<PageCapture> => {
    if (!body) throw httpError(400, "ZIP がありません");
    if (running) throw captureError("busy");
    running = true;
    try {
      await cleanupStaleCallDirs({ root });
      const owner = await createCallDirs({ root });
      try {
        const work = await mkdtemp(join(owner.tmp, "capture-"));
        const site = await extractSite(body, work, options.limits);
        return await runCapture(
          site,
          join(work, "run"),
          signal,
          (options.resolveLandlockExec ?? resolveLandlockWrapper)(),
        );
      } finally {
        await rm(owner.root, { recursive: true, force: true });
      }
    } finally {
      running = false;
    }
  };
}

function isSafeName(name: string): boolean {
  return !/[\\\0]/.test(name) && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

async function extractSite(
  body: ReadableStream<Uint8Array>,
  work: string,
  { maxBytes, maxEntries }: ArchiveLimits,
): Promise<string> {
  const archive = join(work, "site.zip");
  // ヘッダと名前の分だけ、内容の上限より大きくなる
  const maxArchiveBytes = maxBytes + maxEntries * 1024;
  let received = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      callback(received > maxArchiveBytes ? httpError(413, "ZIP が大きすぎます") : null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
    limit,
    createWriteStream(archive, { mode: 0o600 }),
  );
  const { entries, dataLimit } = await readZipArchive(archive, { maxBytes, maxEntries });
  const site = join(work, "site");
  await mkdir(site);
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (!isSafeName(entry.name)) throw httpError(400, "ZIP のパスが不正です");
    const target = join(site, entry.name);
    await mkdir(dirname(target), { recursive: true });
    await extractZipEntry({ archive, entry, target, dataLimit });
  }
  await rm(archive);
  return site;
}

/** Chromium とドライバの起動に要る場所だけ。作業領域・会話ストア・ホームは読めない */
async function captureReadRoots(site: string): Promise<string[]> {
  const project = dirname(SERVER_ROOT);
  return [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/etc/ld.so.cache",
    "/etc/ssl",
    "/etc/fonts",
    "/etc/passwd",
    "/etc/nsswitch.conf",
    "/var/cache/fontconfig",
    "/proc",
    "/sys/devices/system/cpu",
    "/dev",
    await realpath(process.execPath),
    join(SERVER_ROOT, "src"),
    join(SERVER_ROOT, "node_modules"),
    join(SERVER_ROOT, "package.json"),
    join(SERVER_ROOT, "tsconfig.json"),
    join(project, "node_modules"),
    join(project, "package.json"),
    resolveBrowsersPath(),
    site,
  ];
}

async function runCapture(
  site: string,
  tempRoot: string,
  signal: AbortSignal,
  landlockExec: string | undefined,
): Promise<PageCapture> {
  const shell = resolveTrustedExecutable("bash", RUNTIME_PROBE_PATH_DIRS);
  if (!shell || !landlockExec) throw captureError("unrestricted");
  const readRoots = await captureReadRoots(site);
  signal.throwIfAborted();
  const output = await new Promise<string>((resolveOutput, reject) => {
    const child = spawn(
      landlockExec,
      ["--norc", "-c", 'exec "$@"', "capture", process.execPath, "--import", "tsx", CAPTURE_ENTRY, site, tempRoot],
      {
        cwd: SERVER_ROOT,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...runtimeProbeEnv(RUNTIME_PROBE_PATH_DIRS),
          PLAYWRIGHT_BROWSERS_PATH: resolveBrowsersPath(),
          ...landlockRulesEnv({
            shell,
            // 同時実行の枠だけは u7agent-browser と共有する。会話から差し替えられるので symlink を辿らない
            roots: [
              { path: tempRoot, create: true },
              { path: BROWSER_TEMP_ROOT, create: true, noFollow: true },
              { path: "/dev/null" },
              { path: "/dev/shm" },
            ],
            readRoots,
            allowedPorts: `${BROWSER_PORT_RANGE_START}-${BROWSER_PORT_RANGE_END}`,
          }),
        },
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let failure: Error | undefined;
    const stop = (error: Error): void => {
      failure ??= error;
      killProcessTree(child);
    };
    const timer = setTimeout(() => stop(captureError("timeout")), KILL_AFTER_MS);
    const onAbort = () => stop(httpError(499, "中断されました"));
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_OUTPUT_BYTES) stop(captureError("failed"));
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < STDERR_LIMIT) stderr += chunk.toString("utf8").slice(0, STDERR_LIMIT);
    });
    child.on("error", (error) => {
      failure ??= error;
    });
    child.on("close", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (stderr !== "") console.warn(`[u7agent-sandbox] page capture: ${stderr.trim()}`);
      if (failure) reject(failure);
      else resolveOutput(Buffer.concat(chunks).toString("utf8"));
    });
  });
  return parseOutput(output);
}

function parseOutput(output: string): PageCapture {
  let parsed: CaptureOutput | { error: CaptureFailure };
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    throw captureError("failed");
  }
  if ("error" in parsed) throw captureError(parsed.error);
  return { image: Buffer.from(parsed.image, "base64"), externalBlocked: parsed.externalBlocked };
}
