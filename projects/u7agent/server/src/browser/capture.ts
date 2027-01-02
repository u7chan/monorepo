/**
 * 共有する成果物の撮影プロセス (docs/browser.md#共有物の撮影)。引数は撮影するフォルダと一時領域。フォルダを配信して撮り、結果を JSON で stdout へ返す。
 * ページは信頼しないので、読み取りが制限されていなければ開かない。
 */
import { readdir } from "node:fs/promises";
import type { Page } from "playwright-core";
import { ConcurrencyLimitError } from "./concurrency";
import {
  CAPTURE_DEADLINE_MS,
  CAPTURE_MAX_IMAGE_BYTES,
  CAPTURE_READY_TIMEOUT_MS,
  CAPTURE_REDUCED_SCALE,
  CAPTURE_SETTLE_MS,
  CAPTURE_VIEWPORT,
  type CaptureFailure,
  type CaptureOutput,
} from "./capture-protocol";
import { CallDeadlineError, openBrowserSession, type BrowserSession } from "./session";
import { serveStaticSite } from "./static-site";

class CaptureError extends Error {
  constructor(readonly reason: CaptureFailure) {
    super(reason);
    this.name = "CaptureError";
  }
}

async function assertReadsRestricted(): Promise<void> {
  const readable = await readdir("/").then(
    () => true,
    () => false,
  );
  if (readable) throw new CaptureError("unrestricted");
}

/** Playwright の screenshot は縮小できないため、CDP を直接使う */
async function shootReduced(page: Page): Promise<Buffer> {
  const session = await page.context().newCDPSession(page);
  const { data } = await session.send("Page.captureScreenshot", {
    format: "png",
    clip: { x: 0, y: 0, ...CAPTURE_VIEWPORT, scale: CAPTURE_REDUCED_SCALE },
  });
  return Buffer.from(data, "base64");
}

async function shoot({ page }: BrowserSession, url: string): Promise<Buffer> {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: CAPTURE_READY_TIMEOUT_MS });
  // 読み込みが終わり切らないページも、その時点の見た目で撮る
  await page.waitForLoadState("load", { timeout: CAPTURE_READY_TIMEOUT_MS }).catch(() => {});
  await page.waitForTimeout(CAPTURE_SETTLE_MS);
  if (!page.url().startsWith(url)) throw new CaptureError("left_site");
  if (response?.ok() !== true) throw new CaptureError("failed");
  let image = await page.screenshot({ type: "png", animations: "disabled" });
  if (image.byteLength > CAPTURE_MAX_IMAGE_BYTES) image = await shootReduced(page);
  if (image.byteLength > CAPTURE_MAX_IMAGE_BYTES) throw new CaptureError("failed");
  return image;
}

async function capture(dir: string, tempRoot: string): Promise<CaptureOutput> {
  await assertReadsRestricted();
  let externalBlocked = false;
  const session = await openBrowserSession({
    deadlineMs: CAPTURE_DEADLINE_MS,
    viewport: CAPTURE_VIEWPORT,
    onlyFixture: true,
    tempRoot,
    onDeny: () => {
      externalBlocked = true;
    },
  });
  try {
    const site = await serveStaticSite(dir, session.ports.fixture);
    try {
      const image = await shoot(session, site.url);
      return { image: image.toString("base64"), externalBlocked };
    } finally {
      await site.close();
    }
  } catch (error) {
    throw session.timedOut ? new CaptureError("timeout") : error;
  } finally {
    await session.close();
  }
}

function failureOf(error: unknown): CaptureFailure {
  if (error instanceof CaptureError) return error.reason;
  if (error instanceof ConcurrencyLimitError) return "busy";
  // Playwright の各操作の期限は、呼び出し全体の期限より先に切れることがある
  if (error instanceof CallDeadlineError || (error instanceof Error && error.name === "TimeoutError")) return "timeout";
  process.stderr.write(`u7agent-capture: ${error instanceof Error ? error.message : String(error)}\n`);
  return "failed";
}

const output: CaptureOutput | { error: CaptureFailure } = await capture(
  process.argv[2] ?? "",
  process.argv[3] ?? "",
).catch((error) => ({
  error: failureOf(error),
}));
process.stdout.write(JSON.stringify(output), () => process.exit(0));
