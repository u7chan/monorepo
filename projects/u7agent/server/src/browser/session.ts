/**
 * single-shot のブラウザ起動 (呼び出しごとに一時領域・proxy・ブラウザを持ち状態を残さない)。
 * 起動途中の例外でも後始末してから投げ、終了は正常 / 例外 / 期限超過で同じ経路を通る。
 */
import { rm } from "node:fs/promises";
// Playwright はモジュールの読み込み時に同梱先を確定するため、playwright-core より先に読む (import の順序が効く)
import "./environment";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { acquireConcurrencySlot, type ConcurrencySlot } from "./concurrency";
import { CALL_DEADLINE_MS, VIEWPORT } from "./limits";
import { browserArguments, installReachPolicy } from "./policy";
import { browserPortsForSlot, type BrowserPorts } from "./ports";
import { startDenyAllProxy, type DenyAllProxy } from "./proxy";
import { cleanupStaleCallDirs, createCallDirs, type CallDirs } from "./temp";

export class CallDeadlineError extends Error {
  constructor(deadlineMs: number) {
    super(`期限 (${deadlineMs} ms) を超えたため中断しました`);
    this.name = "CallDeadlineError";
  }
}

export interface BrowserSession {
  context: BrowserContext;
  page: Page;
  dirs: CallDirs;
  /**
   * この呼び出しが待ち受けるポート (proxy / fixture / 閉じた検証用)。サンドボックスの Landlock は
   * 接続先ポートしか制限できないため、待受を許可レンジ内に収める (ports.ts)。
   */
  readonly ports: BrowserPorts;
  /** proxy が拒否した宛先。proxy を経由して拒否されたことを確かめるために見る */
  readonly denials: readonly string[];
  readonly timedOut: boolean;
  /** 後始末まで含めて閉じ終わったとき。`run` は戻らない任意コードを打ち切る判定に使う */
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export interface OpenBrowserSessionOptions {
  deadlineMs?: number;
  viewport?: { width: number; height: number };
  /** 通信先をこの呼び出しの `ports.fixture` だけに絞る。信頼しないページを開く撮影が使う */
  onlyFixture?: boolean;
  /** HOME / TMPDIR の置き場。既定は会話の bash からも書ける `/tmp` の下 */
  tempRoot?: string;
  /** proxy と route のどちらかで通信を拒否するたびに呼ぶ */
  onDeny?: (target: string) => void;
  log?: (message: string) => void;
}

/**
 * 起動から終了までを 1 つの関数に閉じる。期限は起動中の処理も覆い、超過したら起動の完了を待ってから閉じる
 * (起動中に閉じるとブラウザが孤児になり、削除済みの一時領域を掴み続ける)。
 */
export async function openBrowserSession(options: OpenBrowserSessionOptions = {}): Promise<BrowserSession> {
  const deadlineMs = options.deadlineMs ?? CALL_DEADLINE_MS;
  const log = options.log ?? (() => {});
  const viewport = options.viewport ?? VIEWPORT;

  const denials: string[] = [];
  let dirs: CallDirs | undefined;
  let slot: ConcurrencySlot | undefined;
  let ports: BrowserPorts | undefined;
  let proxy: DenyAllProxy | undefined;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let launching: Promise<Browser> | undefined;
  let timedOut = false;
  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let resolveClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  /**
   * 後始末。期限の timer と本体の finally が同時に呼んでも 1 回だけ実行し、2 回目以降は同じ完了を待つ
   * (閉じ終わったことを待てないと、`run` が任意コードを打ち切ってプロセスを終えられない)。
   */
  const shutdown = (): Promise<void> => {
    closing ??= (async () => {
      if (timer) clearTimeout(timer);
      const failures: unknown[] = [];
      await (launching ?? Promise.resolve()).catch(() => undefined);
      if (context) await context.close().catch((error: unknown) => failures.push(error));
      if (browser) await browser.close().catch((error: unknown) => failures.push(error));
      if (proxy) await proxy.close().catch((error: unknown) => failures.push(error));
      if (dirs) await rm(dirs.root, { recursive: true, force: true }).catch((error: unknown) => failures.push(error));
      if (slot) await slot.release().catch((error: unknown) => failures.push(error));
      for (const failure of failures) log(`後始末に失敗しました: ${(failure as Error).message}`);
      resolveClosed();
    })();
    return closing;
  };

  try {
    // 自分の起動時刻を読めない (/proc が無い) ときに、掃除で他人の領域を消さないよう自分の領域を先に作る
    dirs = await createCallDirs({ root: options.tempRoot });
    // Playwright は profile を os.tmpdir() 配下へ作るため、起動前に TMPDIR を差し替える
    process.env.HOME = dirs.home;
    process.env.TMPDIR = dirs.tmp;
    const stale = await cleanupStaleCallDirs({ root: options.tempRoot, log });
    if (stale.length > 0) log(`終了済みの一時領域を回収しました (${stale.length} 件)`);
    // 上限に達していたらブラウザを起動せずに落とす (資源の入場制御)
    slot = await acquireConcurrencySlot({ log });
    // 枠の番号から待受ポートを決める。レンジ内の空き探索をしないのは、閉じた検証用ポートを
    // 同じ呼び出しの fixture が取り直すのを構造で防ぐため (ports.ts)
    ports = browserPortsForSlot(slot.index);
    proxy = await startDenyAllProxy({
      port: ports.proxy,
      onDeny: (target) => {
        denials.push(target);
        options.onDeny?.(target);
      },
    });
    timer = setTimeout(() => {
      timedOut = true;
      log(`期限 (${deadlineMs} ms) を超えたため中断します`);
      void shutdown();
    }, deadlineMs);
    timer.unref();

    const onlyPort = options.onlyFixture ? ports.fixture : undefined;
    const args = browserArguments(proxy.server, onlyPort);
    launching = chromium.launch({ headless: true, args, timeout: deadlineMs });
    browser = await launching;
    launching = undefined;
    context = await browser.newContext({ viewport, serviceWorkers: "block" });
    await installReachPolicy(context, { onlyPort, onDeny: options.onDeny });
    if (timedOut) throw new CallDeadlineError(deadlineMs);
    const page = await context.newPage();
    return {
      context,
      page,
      dirs,
      ports,
      denials,
      get timedOut() {
        return timedOut;
      },
      closed,
      close: shutdown,
    };
  } catch (error) {
    await shutdown();
    throw timedOut && !(error instanceof CallDeadlineError) ? new CallDeadlineError(deadlineMs) : error;
  }
}
