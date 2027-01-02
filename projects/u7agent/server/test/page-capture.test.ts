// 共有物の撮影。実ブラウザを Landlock 下で動かし、撮れること・外へ出られないこと・後始末を検証する。
// ページと秘密値はすべて架空のもので、外部へは通信しない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveSiteFile } from "../src/browser/static-site";
import { landlockRulesEnv, resolveLandlockWrapper } from "../src/sandbox/landlock";
import { SANDBOX_EXTERNAL_BLOCKED_HEADER } from "../src/sandbox/protocol";
import { createSandboxService } from "../src/sandbox/service";
import { createZipStream } from "../src/sandbox/zip";
import { inspectSharedThumbnailPng } from "../src/shared-thumbnails";

const TOKEN = "page-capture-test-token";
const WRAPPER = resolveLandlockWrapper();
const BROWSERS =
  process.env.PLAYWRIGHT_BROWSERS_PATH ?? [join(process.env.HOME ?? "", ".cache/ms-playwright")].find(existsSync);
const SKIP = WRAPPER === undefined || BROWSERS === undefined ? "Landlock のラッパーかブラウザがありません" : false;

function setup(t: test.TestContext, wrapper: () => string | undefined = () => WRAPPER) {
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (BROWSERS !== undefined) process.env.PLAYWRIGHT_BROWSERS_PATH = BROWSERS;
  const root = mkdtempSync(join(tmpdir(), "u7agent-capture-root-"));
  // 展開先は bash から書ける /tmp の外が前提なので、テストでもリポジトリの中に置く
  const home = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".capture-home-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root, homeDir: home, resolveLandlockExec: wrapper });
  t.after(() => {
    service.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = previous;
  });
  const capture = (files: Record<string, string>, signal?: AbortSignal) =>
    service.app.request("/v1/pages/capture", {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: createZipStream(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text) }))),
      duplex: "half",
      ...(signal ? { signal } : {}),
    } as RequestInit);
  const leftovers = () => {
    const dir = join(home, ".local/state/u7agent/page-capture");
    return existsSync(dir) ? readdirSync(dir) : [];
  };
  return { root, capture, leftovers };
}

test(
  "成果物を撮ると、サムネイルの検証を通る 16:10 の PNG が返り、展開したファイルは残らない",
  { skip: SKIP },
  async (t) => {
    const { capture, leftovers } = setup(t);
    const response = await capture({
      "index.html": `<!doctype html><link rel="stylesheet" href="/css/a.css"><h1>架空のページ</h1>`,
      "css/a.css": "body{background:#08f}",
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get(SANDBOX_EXTERNAL_BLOCKED_HEADER), "false");
    const image = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual(inspectSharedThumbnailPng(image), { width: 1280, height: 800 });
    assert.deepEqual(leftovers(), []);
  },
);

test("圧縮が効かないページも、縮小して保存できる大きさに収める", { skip: SKIP }, async (t) => {
  const { capture } = setup(t);
  const response = await capture({
    "index.html": `<!doctype html><style>body{margin:0}</style><canvas width="1280" height="800"></canvas><script>
const context = document.querySelector("canvas").getContext("2d");
const image = context.createImageData(1280, 800);
for (let i = 0; i < image.data.length; i += 1) image.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
context.putImageData(image, 0, 0);
</script>`,
  });
  assert.equal(response.status, 200);
  const image = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(inspectSharedThumbnailPng(image), { width: 960, height: 600 });
});

test("ページは自分の配信元のほかへ、ほかのループバックと UDP も含めて届かない", { skip: SKIP }, async (t) => {
  const { capture } = setup(t);
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    res.end("ok");
  });
  // 許可レンジの中の待受でも、自分の配信元でなければ届かない
  await new Promise<void>((resolve) => server.listen(18199, "127.0.0.1", resolve));
  const udp = createSocket("udp4");
  udp.on("message", () => hits.push("udp"));
  await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    udp.close();
  });
  const other = "http://127.0.0.1:18199";
  const response = await capture({
    "index.html": `<!doctype html><img src="${other}/img"><iframe src="${other}/frame"></iframe>
<script>
fetch("${other}/fetch").catch(() => {});
new WebSocket("ws://127.0.0.1:18199/ws");
const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] });
pc.createDataChannel("x"); pc.createOffer().then((offer) => pc.setLocalDescription(offer));
</script>`,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(SANDBOX_EXTERNAL_BLOCKED_HEADER), "true");
  assert.deepEqual(hits, []);
});

test("ページが別の場所へ移動したら、移動先を撮らずに 422 を返す", { skip: SKIP }, async (t) => {
  const { capture, leftovers } = setup(t);
  const response = await capture({ "index.html": `<script>location.href = "http://192.0.2.1/"</script>` });
  assert.equal(response.status, 422);
  assert.deepEqual(leftovers(), []);
});

test("外部への WebSocket だけを拒否したときも、外部を読み込めなかったと伝える", { skip: SKIP }, async (t) => {
  const { capture } = setup(t);
  const response = await capture({ "index.html": `<h1>x</h1><script>new WebSocket("ws://192.0.2.1/")</script>` });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(SANDBOX_EXTERNAL_BLOCKED_HEADER), "true");
});

test(
  "スクリプトが固まって読み込みが終わらないページは、失敗ではなく時間切れの 504 を返す",
  { skip: SKIP },
  async (t) => {
    const { capture, leftovers } = setup(t);
    assert.equal((await capture({ "index.html": "<script>while (true) {}</script>" })).status, 504);
    assert.deepEqual(leftovers(), []);
  },
);

test("noFollow の書き込み root が symlink なら、リンク先を許可せずに実行を止める", { skip: SKIP }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "u7agent-capture-link-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"));
  symlinkSync(join(dir, "nowhere"), join(dir, "dangling"));
  const run = (name: string, noFollow: boolean) =>
    spawnSync(WRAPPER!, ["--norc", "-c", "echo ran"], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        ...landlockRulesEnv({ shell: "/bin/bash", roots: [{ path: join(dir, name), create: true, noFollow }] }),
      },
    }).stdout;
  assert.equal(run("real", true), "ran\n");
  assert.equal(run("link", false), "ran\n");
  assert.equal(run("link", true), "");
  assert.equal(run("dangling", true), "");
});

test("会話の bash から書ける場所は、同時実行の枠だけを symlink を辿らない指定で渡す", { skip: SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "u7agent-capture-rules-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spy = join(dir, "wrapper");
  writeFileSync(spy, `#!/bin/bash\nprintf %s "$U7AGENT_LANDLOCK_RULES" > ${join(dir, "rules")}\n`, { mode: 0o755 });
  const { capture } = setup(t, () => spy);
  await capture({ "index.html": "x" });
  const rules = JSON.parse(readFileSync(join(dir, "rules"), "utf8")) as { path: string; noFollow?: boolean }[];
  const shared = rules.filter((rule) => rule.path.startsWith("/tmp"));
  assert.deepEqual(shared, [{ path: "/tmp/u7agent-browser", create: true, noFollow: true }]);
});

test("読み取りを制限できないラッパーでは、ページを開かずに 503 を返す", { skip: SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "u7agent-capture-wrapper-"));
  const loose = join(dir, "wrapper");
  writeFileSync(loose, '#!/bin/bash\nexec bash "$@"\n', { mode: 0o755 });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { capture } = setup(t, () => loose);
  assert.equal((await capture({ "index.html": "x" })).status, 503);
  const { capture: missing } = setup(t, () => undefined);
  assert.equal((await missing({ "index.html": "x" })).status, 503);
});

test("撮影中の 2 件目は 429 で断り、中断すると片付けて次を受け付ける", { skip: SKIP }, async (t) => {
  const { capture, leftovers } = setup(t);
  const controller = new AbortController();
  const first = capture({ "index.html": "x" }, controller.signal);
  while (leftovers().length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await capture({ "index.html": "x" })).status, 429);
  controller.abort();
  assert.notEqual((await first).status, 200);
  assert.deepEqual(leftovers(), []);
  assert.equal((await capture({ "index.html": "x" })).status, 200);
});

test("展開先の外を指す ZIP は、何も残さずに拒否する", async (t) => {
  const { capture, leftovers } = setup(t);
  assert.equal((await capture({ "index.html": "x", "../escape.html": "x" })).status, 400);
  assert.deepEqual(leftovers(), []);
});

test("一致しないパスには index.html を返し、拡張子を省いたパスとフォルダは実ファイルへ解決する", () => {
  const files = new Map(["/index.html", "/about.html", "/docs/index.html", "/a.css"].map((path) => [path, path]));
  assert.equal(resolveSiteFile(files, "/"), "/index.html");
  assert.equal(resolveSiteFile(files, "/about"), "/about.html");
  assert.equal(resolveSiteFile(files, "/docs/"), "/docs/index.html");
  assert.equal(resolveSiteFile(files, "/a.css"), "/a.css");
  assert.equal(resolveSiteFile(files, "/missing/route"), "/index.html");
});
