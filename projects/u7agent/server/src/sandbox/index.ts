/**
 * サンドボックス側の起動エントリ (BFF とは別プロセス・別コンテナ。同一イメージを command 差し替えで共用する)。
 * 環境変数は docs/sandbox-api.md を参照。listen はこのファイルだけが行う。
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { SANDBOX_DEFAULT_PORT, SANDBOX_MAX_HEADER_BYTES } from "./protocol";
import { prepareRootCwd } from "./root-cwd";
import { createSandboxService } from "./service";
import { recoverSkillSources } from "./skill-sources";
import { warmSkillsScanner } from "./skills-scan";

const ENTRY_PATH = fileURLToPath(import.meta.url);

const PORT = Number(process.env.SANDBOX_PORT) || SANDBOX_DEFAULT_PORT;
const HOST = process.env.SANDBOX_HOST || "0.0.0.0";
const ROOT_CWD = process.env.PI_SANDBOX_CWD || "/workspace";
const TOKEN = process.env.PI_SANDBOX_TOKEN?.trim() ?? "";

async function main() {
  if (TOKEN.length < 16) {
    console.error(
      "[u7agent-sandbox] PI_SANDBOX_TOKEN に 16 文字以上の共有トークンを設定してください (未認証要求は拒否されます)。",
    );
    process.exit(1);
  }
  // 作業領域を用意できないときは案内を出して終了する (ツール実行がランタイムに失敗するより起動時に止める)。
  // 永続作業領域が無い場合 (ローカル実行など) はここで作る。
  const prepared = await prepareRootCwd(ROOT_CWD);
  if (!prepared.ok) {
    console.error(`[u7agent-sandbox] ${prepared.message}`);
    process.exit(1);
  }

  await recoverSkillSources(prepared.path).catch((error: unknown) => {
    console.warn(`[u7agent-sandbox] 同期元の復旧に失敗しました: ${String(error)}`);
  });
  const service = createSandboxService({ token: TOKEN, rootCwd: prepared.path });
  // スキル走査の worker を先に立ち上げる (初回の一覧 / セッション作成で SDK の import を待たせない)
  void warmSkillsScanner().catch((error: unknown) => {
    console.warn(`[u7agent-sandbox] スキル走査スレッドを起動できませんでした: ${String(error)}`);
  });
  const server = serve(
    {
      fetch: service.app.fetch,
      port: PORT,
      hostname: HOST,
      serverOptions: { maxHeaderSize: SANDBOX_MAX_HEADER_BYTES },
    },
    (info) => {
      console.log(`[u7agent-sandbox] http://${HOST}:${info.port}`);
      console.log(`[u7agent-sandbox] working directory: ${prepared.path}`);
    },
  );

  const shutdown = () => {
    service.close();
    server.close(() => process.exit(0));
    // 実行中の子プロセス回収を待っても閉じない場合の保険。
    setTimeout(() => process.exit(0), 3000).unref?.();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

// cwd 相対の .env は読まない (pnpm --filter 起動では cwd が server/ になり、環境変数はデプロイ側が渡す)。
if (process.argv[1] && resolve(process.argv[1]) === ENTRY_PATH) {
  await main();
}
