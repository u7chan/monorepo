import { join } from "node:path";
import { Hono } from "hono";

const ASSETS_DIR = join(import.meta.dir, "../client/assets");
const FILES = ["icon-192.png", "icon-512.png", "icon-maskable-512.png"];

// index.html のリンクは Bun が書き換えて配信するが、manifest の中の src は書き換えないため、固定パスで返す。
export function createIconRoutes() {
  const icons = new Hono();

  for (const file of FILES) {
    icons.get(`/${file}`, async (c) =>
      c.body(await Bun.file(join(ASSETS_DIR, file)).arrayBuffer(), 200, {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=86400",
      }),
    );
  }

  return icons;
}
