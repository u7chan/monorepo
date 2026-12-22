import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { staticRoutes } from "../src/server/static";

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  development: false,
  routes: staticRoutes,
  fetch: () => new Response(null, { status: 404 }),
});

afterAll(() => server.stop(true));

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngSize(bytes: Buffer): string {
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);

  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

async function get(path: string): Promise<Response> {
  const response = await fetch(new URL(path, server.url));

  expect(response.status).toBe(200);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");

  return response;
}

describe("ブラウザ用の静的アセット", () => {
  test("HTML のバンドル後も favicon・manifest・Apple touch icon を参照できる", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "cost-master-assets-"));

    try {
      // bun:test 内の HTML バンドルは参照先の解決に失敗するため、別プロセスを使う
      const result = Bun.spawnSync({
        cmd: [process.execPath, "build", "./index.html", "--outdir", outputDir],
        cwd: new URL("..", import.meta.url).pathname,
      });

      expect(result.exitCode, result.stderr.toString()).toBe(0);

      const page = pathToFileURL(join(outputDir, "index.html"));
      const html = await Bun.file(page).text();
      const linked = (rel: string) => {
        const href = html.match(new RegExp(`<link\\b(?=[^>]*\\brel="${rel}")[^>]*\\bhref="([^"]+)"`))?.[1];

        expect(href, rel).toBeDefined();

        return Bun.file(new URL(href!, page));
      };

      expect(pngSize(Buffer.from(await linked("icon").arrayBuffer()))).toBe("32x32");
      expect(pngSize(Buffer.from(await linked("apple-touch-icon").arrayBuffer()))).toBe("180x180");
      expect(await linked("manifest").json()).toMatchObject({ name: "Cost Master" });
    } finally {
      rmSync(outputDir, { recursive: true, force: true });
    }
  });

  test("manifest はルートから standalone で起動し、宣言どおりのサイズのアイコンを指す", async () => {
    const response = await get("/manifest.webmanifest");

    expect(response.headers.get("content-type")).toBe("application/manifest+json");
    expect(response.headers.get("cache-control")).toBe("no-cache");

    const manifest = (await response.json()) as { icons: { src: string; sizes: string; purpose: string }[] };

    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`)).toEqual([
      "192x192 any",
      "512x512 any",
      "512x512 maskable",
    ]);

    for (const icon of manifest.icons) {
      const image = await get(icon.src);

      expect(image.headers.get("content-type")).toBe("image/png");
      expect(image.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(pngSize(Buffer.from(await image.arrayBuffer()))).toBe(icon.sizes);
    }
  });

  test("/apple-touch-icon.png は 180px の PNG を返す", async () => {
    const response = await get("/apple-touch-icon.png");

    expect(response.headers.get("content-type")).toBe("image/png");
    expect(pngSize(Buffer.from(await response.arrayBuffer()))).toBe("180x180");
  });

  test("/favicon.ico は 16・32・48px を含む ICO を返す", async () => {
    const response = await get("/favicon.ico");

    expect(response.headers.get("content-type")).toBe("image/x-icon");

    const bytes = Buffer.from(await response.arrayBuffer());

    expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt16LE(4)]).toEqual([0, 1, 3]);
    expect([0, 1, 2].map((index) => bytes[6 + index * 16])).toEqual([16, 32, 48]);
  });
});
