import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createHarness, type Harness } from "./harness";

const ROOT = join(import.meta.dir, "..");
let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

function pngSize(bytes: Buffer): string {
  expect(bytes.toString("latin1", 1, 4)).toBe("PNG");

  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

describe("PWA アイコン", () => {
  test("manifest のアイコンを、未ログインでも宣言どおりの大きさで返す", async () => {
    const manifest = await Bun.file(join(ROOT, "src/client/manifest.webmanifest")).json();

    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.icons.map((icon: { purpose: string }) => icon.purpose)).toEqual(["any", "any", "maskable"]);

    for (const icon of manifest.icons) {
      const response = await harness.app.request(icon.src);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(pngSize(Buffer.from(await response.arrayBuffer()))).toBe(icon.sizes);
    }
  });

  test("apple-touch-icon は 180px", async () => {
    const bytes = await Bun.file(join(ROOT, "src/client/assets/apple-touch-icon.png")).arrayBuffer();

    expect(pngSize(Buffer.from(bytes))).toBe("180x180");
  });
});
