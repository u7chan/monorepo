/**
 * 撮影するフォルダをループバックで配信する。公開先の配信規則 (docs/static-sharing-design.md#spa-の配信) に合わせ、
 * 一致しないパスには `index.html` を返す。
 */
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join, relative, sep } from "node:path";
import { contentTypeFor } from "../static-asset-types";

export interface StaticSite {
  url: string;
  close(): Promise<void>;
}

async function listFiles(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(`/${relative(dir, path).split(sep).join("/")}`, path);
  }
  return files;
}

function requestPath(url: string | undefined): string {
  try {
    return decodeURIComponent(new URL(url ?? "/", "http://127.0.0.1").pathname);
  } catch {
    return "/";
  }
}

export function resolveSiteFile(files: ReadonlyMap<string, string>, path: string): string | undefined {
  const base = path.replace(/\/+$/, "");
  return files.get(path) ?? files.get(`${base}.html`) ?? files.get(`${base}/index.html`) ?? files.get("/index.html");
}

export async function serveStaticSite(dir: string, port: number): Promise<StaticSite> {
  const files = await listFiles(dir);
  const server = createServer((req, res) => {
    void (async () => {
      const file = resolveSiteFile(files, requestPath(req.url));
      if (file === undefined || (req.method !== "GET" && req.method !== "HEAD")) {
        res.writeHead(file === undefined ? 404 : 405).end();
        return;
      }
      const { size } = await stat(file);
      res.writeHead(200, { "content-type": contentTypeFor(file), "content-length": size });
      if (req.method === "HEAD") res.end();
      else
        createReadStream(file)
          .on("error", () => res.destroy())
          .pipe(res);
    })().catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("撮影用の配信ポートを取得できません");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
