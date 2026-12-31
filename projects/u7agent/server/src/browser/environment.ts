/**
 * ブラウザの同梱先を決める。Playwright は読込時に `PLAYWRIGHT_BROWSERS_PATH` を確定するため、
 * `playwright-core` の import より前に既定値を入れる必要がある (明示された値は上書きしない)。
 */

export const DEFAULT_BROWSERS_PATH = "/ms-playwright";

/** 環境変数を優先し、未設定ならイメージの同梱先を使う */
export function resolveBrowsersPath(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  return value && value !== "0" ? value : DEFAULT_BROWSERS_PATH;
}

process.env.PLAYWRIGHT_BROWSERS_PATH = resolveBrowsersPath();
