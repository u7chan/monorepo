// GET / DELETE /api/files。サンドボックスはスタブを注入し、listen せず app.request() で検証する。

import assert from "node:assert/strict";
import test from "node:test";
import { createBffApp } from "../src/app";
import {
  HTML_PREVIEW_CSP_BY_POLICY,
  HTML_PREVIEW_POLICY,
  HTML_PREVIEW_SANDBOX_FLAGS,
  htmlPreviewCsp,
  type HtmlPreviewPolicy,
} from "../src/routes/files";
import { SandboxRequestError, type SandboxWorkspaceClient } from "../src/sandbox/client";
import {
  SANDBOX_MAX_UPLOAD_BYTES,
  type SandboxFileFindResult,
  type SandboxFileListing,
  type SandboxGitInfo,
} from "../src/sandbox/protocol";
import { jsonBody } from "./http-helpers";

const LISTING: SandboxFileListing = {
  path: "src",
  entries: [
    { name: "client", type: "dir" },
    { name: "index.ts", type: "file", size: 12, mtime: 1700000000000 },
  ],
  truncated: false,
};

const FINDING: SandboxFileFindResult = {
  path: "src",
  matches: [
    { path: "client/file.ts", name: "file.ts", type: "file" },
    { path: "files", name: "files", type: "dir" },
  ],
  truncated: false,
};

/** サンドボックスのメソッドが受け取った path を記録するスタブ */
function stubFiles(
  result: SandboxFileListing | Error = LISTING,
  gitResult: SandboxGitInfo | Error = { branch: null },
): {
  workspace: SandboxWorkspaceClient;
  paths: string[];
  gitPaths: string[];
  deleted: string[];
  deletedDirs: string[];
  renamed: Array<{ path: string; name: string }>;
  previewed: string[];
  /** uploadFile へ渡した保存先と名前、本文 (BFF が raw を中継したかの確認) */
  uploads: Array<{ dir: string; name: string; body: string }>;
  /** statFile へ渡した path (存在確認のルート) */
  stat: string[];
  raw: string[];
  /** rawFile へ中継した `Range` (ヘッダ無しは undefined) */
  rawRanges: Array<string | undefined>;
  /** findFiles へ渡した path と照合語 */
  found: Array<{ path: string; query: string }>;
} {
  const paths: string[] = [];
  const gitPaths: string[] = [];
  const deleted: string[] = [];
  const deletedDirs: string[] = [];
  const renamed: Array<{ path: string; name: string }> = [];
  const previewed: string[] = [];
  const uploads: Array<{ dir: string; name: string; body: string }> = [];
  const stat: string[] = [];
  const raw: string[] = [];
  const rawRanges: Array<string | undefined> = [];
  const found: Array<{ path: string; query: string }> = [];
  return {
    paths,
    gitPaths,
    deleted,
    deletedDirs,
    renamed,
    previewed,
    uploads,
    stat,
    raw,
    rawRanges,
    found,
    workspace: {
      previewFile: async (path: string) => {
        previewed.push(path);
        return { text: "hello" };
      },
      statFile: async (path: string) => {
        stat.push(path);
        return { path };
      },
      listFiles: async (path: string) => {
        paths.push(path);
        if (result instanceof Error) throw result;
        return result;
      },
      getGitInfo: async (path: string) => {
        gitPaths.push(path);
        if (gitResult instanceof Error) throw gitResult;
        return gitResult;
      },
      // ファイルスキルの発見はこのテストでは扱わない
      listSkills: async () => ({ skills: [] }),
      // ファイル一覧のテストではディレクトリ作成は使わない
      createDir: async (path: string) => ({ path }),
      renameEntry: async (path: string, name: string) => {
        renamed.push({ path, name });
        return { path: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}`, name };
      },
      deleteFile: async (path: string) => {
        deleted.push(path);
      },
      deleteDirectory: async (path: string) => {
        deletedDirs.push(path);
      },
      // アップロードはファイル画面のドラッグ＆ドロップのテストで使う
      uploadFile: async ({ dir, name, body }) => {
        uploads.push({ dir, name, body: body ? await new Response(body).text() : "" });
        return { path: `${dir ? `${dir}/` : ""}${name}`, name, renamed: false, size: 0 };
      },
      rawFile: async (path: string, options?: { range?: string }) => {
        raw.push(path);
        rawRanges.push(options?.range);
        return { status: 200, contentType: "image/png", body: null };
      },
      // ダウンロードは BFF の中継を file-download.test.ts で見る
      downloadEntry: async () => ({ contentType: "application/zip", contentDisposition: "attachment", body: null }),
      checkDownload: async () => ({ kind: "archive", name: "src.zip", bytes: 0, entries: 0, skipped: [] }),
      findFiles: async (path: string, query: string) => {
        found.push({ path, query });
        return FINDING;
      },
    },
  };
}

/** iframe へ流す CSP。段階 (Lv) ごとの値を 1 箇所で固定する (iframe 側の sandbox 属性は client のテストが見る) */
const CSP_INLINE =
  "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'";
const CSP_ASSETS =
  "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline' 'self'; script-src 'unsafe-inline' 'self'; img-src data: blob: 'self'; font-src data: 'self'; media-src data: blob: 'self'; form-action 'none'";
const CSP_CDN =
  "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline' 'self' https:; script-src 'unsafe-inline' 'self' https:; img-src data: blob: 'self' https:; font-src data: 'self' https:; media-src data: blob: 'self' https:; form-action 'none'";
/** 別のリスナー (プレビュー オリジン) の sandbox 段。storage と、ゲームのマウスルック用の pointer lock を足す */
const CSP_STORAGE_CDN = CSP_CDN.replace(
  "sandbox allow-scripts;",
  "sandbox allow-scripts allow-same-origin allow-pointer-lock;",
);

test("HTML プレビューのポリシーは段階ごとの CSP に固定する", () => {
  assert.equal(htmlPreviewCsp("inline", "isolated"), CSP_INLINE);
  assert.equal(htmlPreviewCsp("assets", "isolated"), CSP_ASSETS);
  assert.equal(htmlPreviewCsp("cdn", "isolated"), CSP_CDN);
  assert.equal(HTML_PREVIEW_POLICY, "cdn", "既定は Lv2 (相対アセット + https:) を想定する");
  // ストレージ有効モードは sandbox 段だけが変わる (読み込めるリソースの段階は同じ)
  assert.equal(HTML_PREVIEW_SANDBOX_FLAGS.isolated, "allow-scripts");
  assert.equal(HTML_PREVIEW_SANDBOX_FLAGS.storage, "allow-scripts allow-same-origin allow-pointer-lock");
  assert.equal(htmlPreviewCsp("cdn", "storage"), CSP_STORAGE_CDN);
  // 外部 URL は Lv2 からのみ許可する
  assert.ok(!htmlPreviewCsp("inline", "isolated").includes("https:"), "inline で外部 URL を許可している");
  assert.ok(!htmlPreviewCsp("assets", "isolated").includes("https:"), "assets で外部 URL を許可している");
  // connect-src を足すとプレビューから fetch / POST できてしまうため、どの段階にも入れない
  for (const level of Object.keys(HTML_PREVIEW_CSP_BY_POLICY) as HtmlPreviewPolicy[]) {
    assert.ok(!htmlPreviewCsp(level, "isolated").includes("connect-src"), `${level} に connect-src がある`);
    assert.ok(!htmlPreviewCsp(level, "storage").includes("connect-src"), `${level} (storage) に connect-src がある`);
    assert.equal(
      htmlPreviewCsp(level, "storage"),
      `sandbox ${HTML_PREVIEW_SANDBOX_FLAGS.storage}; ${HTML_PREVIEW_CSP_BY_POLICY[level]}`,
      `${level} の storage で sandbox 段以外が変わっている`,
    );
  }
});

test("GET /api/files/stat は通常ファイルの実在だけを 200 で返し、本文を取得しない", async () => {
  const { workspace, stat, previewed } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/stat?path=src%2Fhello.txt");
    assert.equal(response.status, 200);
    // 実在の確認結果はキャッシュしない (確認の直後に消える場合まで実在と言い切らない)
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { path: "src/hello.txt" });
    assert.deepEqual(stat, ["src/hello.txt"]);
    assert.deepEqual(previewed, [], "存在確認で本文を取っている");
    // 不存在 (404) と拒否 (400 / root 外・通常ファイル以外) は status と文言をそのまま透過する
    workspace.statFile = async () => {
      throw new SandboxRequestError("Path not found: /tmp/project/gone.md", 404);
    };
    const missing = await bff.app.request("/api/files/stat?path=gone.md");
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "Path not found: /tmp/project/gone.md" });
    workspace.statFile = async () => {
      throw new SandboxRequestError("Not a regular file: /tmp/project/src", 400);
    };
    const refused = await bff.app.request("/api/files/stat?path=src");
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: "Not a regular file: /tmp/project/src" });
    // サンドボックス側の障害と契約外の応答は、実在の確認に使えない 502 へ寄せる
    workspace.statFile = async () => {
      throw new SandboxRequestError("サンドボックスに接続できません", 502);
    };
    assert.equal((await bff.app.request("/api/files/stat?path=src%2Fhello.txt")).status, 502);
    workspace.statFile = async () => ({}) as { path: string };
    assert.equal((await bff.app.request("/api/files/stat?path=src%2Fhello.txt")).status, 502);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/stat はサンドボックス未設定を 503 で返す", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null });
  try {
    assert.equal((await bff.app.request("/api/files/stat?path=a.txt")).status, 503);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/preview validates responses and does not cache content", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.previewFile = async (path) => ({ text: path });
    const response = await bff.app.request("/api/files/preview?path=src%2Fhello.txt");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { text: "src/hello.txt" });
    workspace.previewFile = async () => ({ text: 42 }) as unknown as { text: string };
    assert.equal((await bff.app.request("/api/files/preview?path=x")).status, 502);
    workspace.previewFile = async () => {
      throw new SandboxRequestError("missing", 404);
    };
    assert.equal((await bff.app.request("/api/files/preview?path=x")).status, 404);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/preview answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    assert.equal((await bff.app.request("/api/files/preview?path=README.md")).status, 503);
  } finally {
    await bff.close();
  }
});

test("POST /api/files/upload streams the raw body to the sandbox with the destination and name", async () => {
  const { workspace, uploads } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/upload?path=docs&name=notes.txt", {
      method: "POST",
      body: "hello",
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { path: "docs/notes.txt", name: "notes.txt", renamed: false, size: 0 });
    assert.deepEqual(uploads, [{ dir: "docs", name: "notes.txt", body: "hello" }]);
    // path の省略はワークスペース root (`""`)。BFF が独自の保存先へ寄せない
    await bff.app.request("/api/files/upload?name=root.txt", { method: "POST", body: "x" });
    assert.deepEqual(uploads[1], { dir: "", name: "root.txt", body: "x" });
  } finally {
    await bff.close();
  }
});

test("POST /api/files/upload rejects an invalid name and a declared oversized body before streaming", async () => {
  const { workspace, uploads } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const invalid = await bff.app.request("/api/files/upload?name=..%2Fescape.txt", { method: "POST", body: "x" });
    assert.equal(invalid.status, 400);

    // 本文 (ストリーム) を読む前に、宣言された Content-Length だけで止める
    const oversized = await bff.app.fetch(
      new Request("http://localhost/api/files/upload?name=big.bin", {
        method: "POST",
        headers: { "Content-Length": String(SANDBOX_MAX_UPLOAD_BYTES + 1) },
        body: "",
      }),
    );
    assert.equal(oversized.status, 413);
    assert.match(((await oversized.json()) as { error: string }).error, /too large/);
    assert.deepEqual(uploads, [], "拒否した要求をサンドボックスへ流している");
  } finally {
    await bff.close();
  }
});

test("POST /api/files/upload maps sandbox failures and malformed responses", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.uploadFile = async () => {
      throw new SandboxRequestError("Path escapes the workspace: ../x", 400);
    };
    const refused = await bff.app.request("/api/files/upload?name=x.txt", { method: "POST", body: "x" });
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: "Path escapes the workspace: ../x" });

    workspace.uploadFile = async () => {
      throw new SandboxRequestError("File is too large (max 1 bytes)", 413);
    };
    assert.equal((await bff.app.request("/api/files/upload?name=x.txt", { method: "POST", body: "x" })).status, 413);

    // 契約外の応答は保存結果として信用しない
    workspace.uploadFile = async () => ({ path: 1, name: "x.txt" }) as never;
    const malformed = await bff.app.request("/api/files/upload?name=x.txt", { method: "POST", body: "x" });
    assert.equal(malformed.status, 502);
    assert.match(((await malformed.json()) as { error: string }).error, /不正/);
  } finally {
    await bff.close();
  }
});

test("POST /api/files/upload answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    assert.equal((await bff.app.request("/api/files/upload?name=a.txt", { method: "POST", body: "a" })).status, 503);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> returns .html as an isolated HTML document", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.previewFile = async (path) => ({ text: `<h1>${path}</h1>` });
    const response = await bff.app.request("/api/files/html/report%2Fchart.html");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
    // iframe を隔離するヘッダを固定する (CSP は既定ポリシーの値をそのまま見る)
    assert.equal(response.headers.get("Content-Security-Policy"), CSP_CDN);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    // 本文はサンドボックスが返したテキストをそのまま返す (本文の拡張子は見ない)
    assert.equal(await response.text(), "<h1>report/chart.html</h1>");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> decodes the path parameter exactly once", async () => {
  const { workspace, previewed } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    // クライアントはセグメント単位で encodeURIComponent する (`#` / `?` / `%` を URL の区切りにしない)
    const cases: Array<[string, string]> = [
      ["/api/files/html/dir%2Ffile.html", "dir/file.html"],
      ["/api/files/html/a%20b.html", "a b.html"],
      ["/api/files/html/%E6%97%A5%E6%9C%AC%E8%AA%9E%2Fa.html", "日本語/a.html"],
      ["/api/files/html/a%23b.html", "a#b.html"],
      ["/api/files/html/a%3Fb.html", "a?b.html"],
      ["/api/files/html/a+b.html", "a+b.html"],
      ["/api/files/html/a%252Fb.html", "a%2Fb.html"],
    ];
    for (const [url, expected] of cases) {
      assert.equal((await bff.app.request(url)).status, 200, url);
      assert.equal(previewed.at(-1), expected, url);
    }
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html without a path is a JSON 404, not an HTML document", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    for (const url of ["/api/files/html", "/api/files/html/"]) {
      const response = await bff.app.request(url);
      assert.equal(response.status, 404, url);
      assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/, url);
      assert.deepEqual(await jsonBody(response), { error: "Not found" }, url);
    }
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> serves images from the sandbox raw path", async () => {
  const { workspace, previewed, raw, rawRanges } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.rawFile = async (path, options) => {
      raw.push(path);
      rawRanges.push(options?.range);
      return {
        status: 200,
        contentType: "image/png",
        contentLength: 3,
        acceptRanges: "bytes",
        body: new Blob([new Uint8Array([1, 2, 3])]).stream(),
      };
    };
    const response = await bff.app.request("/api/files/html/dir%2Fcat.PNG");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/png");
    assert.equal(response.headers.get("Content-Length"), "3");
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    // 文書だけに CSP を当てる (画像はサブリソース)
    assert.equal(response.headers.get("Content-Security-Policy"), null);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
    assert.deepEqual(raw, ["dir/cat.PNG"]);
    assert.deepEqual(rawRanges, [undefined], "Range が無い要求でレンジを送っている");
    assert.deepEqual(previewed, [], "画像を preview 経路で読んでいる");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> serves audio from the sandbox raw path", async () => {
  const { workspace, previewed, raw, rawRanges } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.rawFile = async (path, options) => {
      raw.push(path);
      rawRanges.push(options?.range);
      return {
        status: 200,
        contentType: "audio/mpeg",
        contentLength: 4,
        acceptRanges: "bytes",
        body: new Blob([new Uint8Array([1, 2, 3, 4])]).stream(),
      };
    };
    const response = await bff.app.request("/api/files/html/work%2Fassets%2Fmirai.mp3");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "audio/mpeg");
    assert.equal(response.headers.get("Content-Length"), "4");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    // 文書だけに CSP を当てる (音声はサブリソース)
    assert.equal(response.headers.get("Content-Security-Policy"), null);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
    // 音声は raw 経路、テキストは preview 経路 (使い分けを固定する)
    assert.deepEqual(raw, ["work/assets/mirai.mp3"]);
    assert.deepEqual(previewed, []);

    assert.equal((await bff.app.request("/api/files/html/work%2Fassets%2Fmain.js")).status, 200);
    assert.deepEqual(raw, ["work/assets/mirai.mp3"]);
    assert.deepEqual(previewed, ["work/assets/main.js"]);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> accepts every allowlisted audio extension and matches case-insensitively", async () => {
  const { workspace, raw } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.rawFile = async (path) => {
      raw.push(path);
      return { status: 200, contentType: "audio/mpeg", body: new Blob([new Uint8Array([1])]).stream() };
    };
    const paths = [
      "assets/bgm.mp3",
      "assets/song.M4A",
      "assets/voice.ogg",
      "assets/voice.oga",
      "assets/beat.wav",
      "assets/master.flac",
    ];
    for (const path of paths) {
      const response = await bff.app.request(`/api/files/html/${encodeURIComponent(path)}`);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("Content-Type"), "audio/mpeg", path);
    }
    assert.deepEqual(raw, paths);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/raw serves audio and rejects non-allowlisted extensions", async () => {
  const { workspace, raw, rawRanges } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.rawFile = async (path, options) => {
      raw.push(path);
      rawRanges.push(options?.range);
      return {
        status: 200,
        contentType: "audio/mpeg",
        contentLength: 4,
        acceptRanges: "bytes",
        body: new Blob([new Uint8Array([1, 2, 3, 4])]).stream(),
      };
    };
    const response = await bff.app.request("/api/files/raw?path=assets%2Fbgm.mp3");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "audio/mpeg");
    assert.equal(response.headers.get("Content-Length"), "4");
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(raw, ["assets/bgm.mp3"]);

    for (const path of ["assets/page.html", "assets/vector.svg", "assets/movie.mp4", "assets/notes.txt"]) {
      const rejected = await bff.app.request(`/api/files/raw?path=${encodeURIComponent(path)}`);
      assert.equal(rejected.status, 400, path);
      assert.match((await jsonBody(rejected)).error, /^Not a servable file: /, path);
    }
    assert.deepEqual(raw, ["assets/bgm.mp3"], "配信対象外の拡張子をサンドボックスへ読ませている");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/raw relays the range status and headers from the sandbox", async () => {
  const { workspace, raw, rawRanges } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.rawFile = async (path, options) => {
      raw.push(path);
      rawRanges.push(options?.range);
      return {
        status: 206,
        contentType: "audio/mpeg",
        contentLength: 2,
        contentRange: "bytes 1-2/4",
        acceptRanges: "bytes",
        body: new Blob([new Uint8Array([2, 3])]).stream(),
      };
    };
    const partial = await bff.app.request("/api/files/raw?path=assets%2Fbgm.mp3", {
      headers: { Range: "bytes=1-2" },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("Content-Type"), "audio/mpeg");
    assert.equal(partial.headers.get("Content-Length"), "2");
    assert.equal(partial.headers.get("Content-Range"), "bytes 1-2/4");
    assert.equal(partial.headers.get("Accept-Ranges"), "bytes");
    assert.equal(partial.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), new Uint8Array([2, 3]));

    // 416 も例外にせず、Content-Range (全体の長さ) を中継する
    const notSatisfiable = JSON.stringify({ error: "Range is not satisfiable" });
    workspace.rawFile = async (path, options) => {
      raw.push(path);
      rawRanges.push(options?.range);
      return {
        status: 416,
        contentType: "application/json",
        contentLength: notSatisfiable.length,
        contentRange: "bytes */4",
        acceptRanges: "bytes",
        body: new Blob([notSatisfiable]).stream(),
      };
    };
    const unsatisfiable = await bff.app.request("/api/files/raw?path=assets%2Fbgm.mp3", {
      headers: { Range: "bytes=9-" },
    });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers.get("Content-Range"), "bytes */4");
    assert.deepEqual(await jsonBody(unsatisfiable), { error: "Range is not satisfiable" });
    // Range ヘッダをそのままサンドボックスへ中継している (両方の要求で 1 回ずつ)
    assert.deepEqual(rawRanges, ["bytes=1-2", "bytes=9-"]);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/raw answers 503 before the allowlist when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    // 未設定の診断はパスに依存させない (拡張子で 400 になると設定不足が分からなくなる)
    for (const url of [
      "/api/files/raw?path=assets%2Fbgm.mp3",
      "/api/files/raw?path=assets%2Fvector.svg",
      "/api/files/raw?path=assets%2Fcat.png",
      "/api/files/raw",
    ]) {
      const response = await bff.app.request(url);
      assert.equal(response.status, 503, url);
      assert.match((await jsonBody(response)).error, /PI_SANDBOX_URL/, url);
    }
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> serves text assets with an extension-specific Content-Type", async () => {
  const { workspace, previewed, raw } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const cases: Array<[string, string]> = [
      ["/api/files/html/dir%2Fapp.js", "text/javascript; charset=utf-8"],
      ["/api/files/html/app.mjs", "text/javascript; charset=utf-8"],
      ["/api/files/html/dir%2Fapp.css", "text/css; charset=utf-8"],
      ["/api/files/html/data.json", "application/json; charset=utf-8"],
      ["/api/files/html/notes.txt", "text/plain; charset=utf-8"],
    ];
    for (const [url, contentType] of cases) {
      const response = await bff.app.request(url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get("Content-Type"), contentType, url);
      assert.equal(response.headers.get("Cache-Control"), "no-store", url);
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff", url);
      // サブリソースに text/html を返さない (nosniff で MIME エラーにする)
      assert.equal(response.headers.get("Content-Security-Policy"), null, url);
      assert.equal(await response.text(), "hello", url);
    }
    assert.deepEqual(previewed, ["dir/app.js", "app.mjs", "dir/app.css", "data.json", "notes.txt"]);
    assert.deepEqual(raw, [], "テキストアセットを raw 経路で読んでいる");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> rejects extensions that are not servable as assets", async () => {
  const { workspace, previewed, raw } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    // .svg は同一オリジンでスクリプトが動くため配信しない。動画 / フォントも非対応。拡張子なし / dotfile / Object.prototype の名前も対象外にする
    for (const url of [
      "/api/files/html/dir%2Flogo.svg",
      "/api/files/html/app.js.map",
      "/api/files/html/data.yaml",
      "/api/files/html/a.woff2",
      "/api/files/html/movie.mp4",
      "/api/files/html/movie.webm",
      "/api/files/html/dir%2F",
      "/api/files/html/.js",
      "/api/files/html/.mp3",
      "/api/files/html/x.constructor",
      "/api/files/html/x.__proto__",
    ]) {
      const response = await bff.app.request(url);
      assert.equal(response.status, 400, url);
      assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/, url);
      assert.match((await jsonBody(response)).error, /^Not a servable asset: /, url);
    }
    assert.deepEqual(previewed, [], "配信しない拡張子をサンドボックスへ読ませている");
    assert.deepEqual(raw, []);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> maps document failures to HTML documents", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    {
      error: new SandboxRequestError("Path outside the workspace: /etc", 400),
      status: 400,
      message: /outside the workspace/,
    },
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    {
      error: new SandboxRequestError("サンドボックス (http://x) に接続できません: ECONNREFUSED", 502),
      status: 502,
      message: /接続できません/,
    },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles();
    workspace.previewFile = async () => {
      throw item.error;
    };
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.app.request("/api/files/html/chart.html");
      assert.equal(response.status, item.status, item.error.message);
      // iframe の中でも理由が読めるように、エラーも HTML 文書で返す
      assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
      const body = await response.text();
      assert.match(body, item.message);
      assert.match(body, new RegExp(`HTTP ${item.status}`));
    } finally {
      await bff.close();
    }
  }

  // 契約外の応答も JSON に戻さない (iframe の中で読めなくなる)
  const { workspace } = stubFiles();
  workspace.previewFile = async () => ({ text: 42 }) as unknown as { text: string };
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/html/chart.html");
    assert.equal(response.status, 502);
    assert.match(await response.text(), /不正/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> maps asset failures to JSON", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    {
      error: new SandboxRequestError("Path outside the workspace: /etc", 400),
      status: 400,
      message: /outside the workspace/,
    },
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    {
      error: new SandboxRequestError("プレビューは2 MiB以下のファイルに対応しています", 400),
      status: 400,
      message: /2 MiB/,
    },
    {
      error: new SandboxRequestError("サンドボックス (http://x) に接続できません: ECONNREFUSED", 502),
      status: 502,
      message: /接続できません/,
    },
    { error: new SandboxRequestError("サンドボックスが応答しません", 503), status: 503, message: /応答しません/ },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles();
    workspace.previewFile = async () => {
      throw item.error;
    };
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.app.request("/api/files/html/dir%2Fapp.js");
      assert.equal(response.status, item.status, item.error.message);
      // サブリソースに HTML 文書を返すと nosniff 下で MIME エラーになるため JSON で返す
      assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/, item.error.message);
      assert.match((await jsonBody(response)).error, item.message);
    } finally {
      await bff.close();
    }
  }
});

test("GET /api/files/html/<path> escapes the sandbox message", async () => {
  const { workspace } = stubFiles();
  workspace.previewFile = async () => {
    throw new SandboxRequestError('<b onclick="x()">nope</b>', 404);
  };
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/html/chart.html");
    const body = await response.text();
    assert.match(body, /&lt;b onclick=&quot;x\(\)&quot;&gt;nope&lt;\/b&gt;/);
    assert.ok(!body.includes("<b onclick"), "サンドボックス由来の文言をそのまま HTML に入れている");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> answers 503 as an HTML document when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await bff.app.request("/api/files/html/chart.html");
    assert.equal(response.status, 503);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
    const body = await response.text();
    assert.match(body, /PI_SANDBOX_URL/);
    assert.match(body, /PI_SANDBOX_TOKEN/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/html/<path> answers 503 as JSON for assets when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    for (const url of [
      "/api/files/html/dir%2Fapp.js",
      "/api/files/html/dir%2Fcat.png",
      "/api/files/html/assets%2Fbgm.mp3",
    ]) {
      const response = await bff.app.request(url);
      assert.equal(response.status, 503, url);
      assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/, url);
      assert.match((await jsonBody(response)).error, /PI_SANDBOX_URL/);
    }
  } finally {
    await bff.close();
  }
});

// 別オリジン (プレビュー専用リスナー)。同じルートを配るが、文書は storage を有効にした CSP になり、
// 書き込み系の面は載せない (リスナーごとに CSP を選べることをここで固定する)
test("previewApp returns HTML documents with the storage-enabled CSP", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    workspace.previewFile = async (path) => ({ text: `<h1>${path}</h1>` });
    const response = await bff.previewApp.request("/api/files/html/report%2Fchart.html");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
    assert.equal(response.headers.get("Content-Security-Policy"), CSP_STORAGE_CDN);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(await response.text(), "<h1>report/chart.html</h1>");
  } finally {
    await bff.close();
  }
});

test("previewApp maps document failures to HTML with the storage-enabled CSP", async () => {
  // サンドボックス未設定 (503) も契約外の応答 (502) も、文書のエラーは HTML 文書で返す
  const notConfigured = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await notConfigured.previewApp.request("/api/files/html/chart.html");
    assert.equal(response.status, 503);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
    assert.equal(response.headers.get("Content-Security-Policy"), CSP_STORAGE_CDN);
    assert.match(await response.text(), /PI_SANDBOX_URL/);
  } finally {
    await notConfigured.close();
  }

  for (const item of [
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ]) {
    const { workspace } = stubFiles();
    workspace.previewFile = async () => {
      throw item.error;
    };
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.previewApp.request("/api/files/html/chart.html");
      assert.equal(response.status, item.status, item.error.message);
      assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
      assert.equal(response.headers.get("Content-Security-Policy"), CSP_STORAGE_CDN);
      assert.match(await response.text(), item.message);
    } finally {
      await bff.close();
    }
  }

  // FilePreviewSchema の検証失敗 (サンドボックスが契約外の本文を返した場合) も例外と同じ 502 の HTML にする
  const { workspace } = stubFiles();
  workspace.previewFile = async () => ({ text: 42 }) as unknown as { text: string };
  const invalid = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await invalid.previewApp.request("/api/files/html/chart.html");
    assert.equal(response.status, 502);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/html/);
    assert.equal(response.headers.get("Content-Security-Policy"), CSP_STORAGE_CDN);
    assert.match(await response.text(), /不正/);
  } finally {
    await invalid.close();
  }
});

test("previewApp keeps asset failures as JSON without a CSP", async () => {
  const { workspace } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    // allowlist 外 (400)
    const rejected = await bff.previewApp.request("/api/files/html/dir%2Flogo.svg");
    assert.equal(rejected.status, 400);
    assert.match(rejected.headers.get("Content-Type") ?? "", /^application\/json/);
    assert.equal(rejected.headers.get("Content-Security-Policy"), null);
    assert.match((await jsonBody(rejected)).error, /^Not a servable asset: /);

    workspace.previewFile = async () => {
      throw new SandboxRequestError("2 MiB を超えています", 400);
    };
    const failed = await bff.previewApp.request("/api/files/html/dir%2Fapp.js");
    assert.equal(failed.status, 400);
    assert.match(failed.headers.get("Content-Type") ?? "", /^application\/json/);
    assert.equal(failed.headers.get("Content-Security-Policy"), null);
  } finally {
    await bff.close();
  }

  const notConfigured = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await notConfigured.previewApp.request("/api/files/html/dir%2Fapp.js");
    assert.equal(response.status, 503);
    assert.match(response.headers.get("Content-Type") ?? "", /^application\/json/);
    assert.equal(response.headers.get("Content-Security-Policy"), null);
    assert.match((await jsonBody(response)).error, /PI_SANDBOX_URL/);
  } finally {
    await notConfigured.close();
  }
});

test("previewApp serves only the HTML preview route", async () => {
  const { workspace, deleted } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    // 書き込み系 (削除 / リネーム / アップロード) と、アプリ側の読み取り面は載せない
    const requests: Array<[string, string]> = [
      ["GET", "/api/files?path=."],
      ["GET", "/api/health"],
      ["GET", "/api/files/preview?path=a.txt"],
      ["POST", "/api/files/rename"],
      ["GET", "/api/sessions"],
    ];
    for (const [method, path] of requests) {
      const response = await bff.previewApp.request(path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
    }
    assert.equal((await bff.previewApp.request("/api/files?path=a.txt", { method: "DELETE" })).status, 404);
    assert.deepEqual(deleted, [], "プレビュー オリジンから削除できている");
  } finally {
    await bff.close();
  }
});

test("GET /api/files relays the sandbox listing", async () => {
  const { workspace, paths } = stubFiles();
  // pi が無くても (ready: false でも) ツリーは開ける
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files?path=src");
    assert.equal(response.status, 200);
    assert.deepEqual(await jsonBody(response), LISTING);
    assert.deepEqual(paths, ["src"]);

    // path 省略時は root
    assert.equal((await bff.app.request("/api/files")).status, 200);
    assert.deepEqual(paths, ["src", "."]);

    const health = await jsonBody(bff.app.request("/api/health"));
    assert.equal(health.ready, false, "ファイル一覧はモデルランタイムの有無に依存しない");
  } finally {
    await bff.close();
  }
});

test("GET /api/files answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await bff.app.request("/api/files");
    assert.equal(response.status, 503);
    const body = await jsonBody(response);
    // 画面に理由を出すため、必要な環境変数を本文に含める
    assert.match(body.error, /PI_SANDBOX_URL/);
    assert.match(body.error, /PI_SANDBOX_TOKEN/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/find relays the name search and does not cache it", async () => {
  const { workspace, found, stat } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/find?path=src&q=find");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), FINDING);
    assert.deepEqual(found, [{ path: "src", query: "find" }]);
    assert.deepEqual(stat, [], "検索で存在確認の API を呼んでいる");

    // path の省略は root、q の省略は空文字のままサンドボックスへ渡す (検証はサンドボックスが行う)
    await bff.app.request("/api/files/find");
    assert.deepEqual(found[1], { path: ".", query: "" });

    // 400 / 404 は status と文言をそのまま透過する
    workspace.findFiles = async () => {
      throw new SandboxRequestError("Search query is required", 400);
    };
    const empty = await bff.app.request("/api/files/find?q=");
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: "Search query is required" });
    workspace.findFiles = async () => {
      throw new SandboxRequestError("Path not found: /tmp/project/nope", 404);
    };
    assert.equal((await bff.app.request("/api/files/find?path=nope&q=a")).status, 404);

    // サンドボックス側の障害と契約外の応答は 502
    workspace.findFiles = async () => {
      throw new SandboxRequestError("サンドボックスに接続できません", 502);
    };
    assert.equal((await bff.app.request("/api/files/find?q=a")).status, 502);
    workspace.findFiles = async () => ({ path: ".", matches: [{ name: "x" }], truncated: false }) as never;
    const malformed = await bff.app.request("/api/files/find?q=a");
    assert.equal(malformed.status, 502);
    assert.deepEqual(await malformed.json(), { error: "サンドボックスのファイル検索結果が不正です" });
  } finally {
    await bff.close();
  }
});

test("GET /api/files/find answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    assert.equal((await bff.app.request("/api/files/find?q=a")).status, 503);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/git returns the directory branch and does not cache it", async () => {
  const { workspace, gitPaths } = stubFiles(LISTING, { branch: "feature/x" });
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/git?path=work%2Fapp");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { branch: "feature/x" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(gitPaths, ["work/app"]);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/git defaults to the root and keeps null outside a repo", async () => {
  const { workspace, gitPaths } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/git");
    assert.equal(response.status, 200, "repo の外はエラーにしない (UI はチップを出さないだけ)");
    assert.deepEqual(await response.json(), { branch: null });
    assert.deepEqual(gitPaths, ["."], "path 省略時は root");
  } finally {
    await bff.close();
  }
});

test("GET /api/files/git maps sandbox failures and rejects malformed responses", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles(LISTING, item.error);
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.app.request("/api/files/git?path=src");
      assert.equal(response.status, item.status, item.error.message);
      assert.match((await jsonBody(response)).error, item.message);
    } finally {
      await bff.close();
    }
  }

  // 契約外の応答 (branch が文字列でも null でもない) は 502
  const malformed = stubFiles(LISTING, { branch: 42 } as never);
  const bff = await createBffApp({
    cwd: "/tmp/project",
    sessionStoreDir: null,
    pi: null,
    workspace: malformed.workspace,
  });
  try {
    const response = await bff.app.request("/api/files/git?path=src");
    assert.equal(response.status, 502);
    assert.match((await jsonBody(response)).error, /git 情報が不正/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files/git answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await bff.app.request("/api/files/git?path=src");
    assert.equal(response.status, 503);
    assert.match((await jsonBody(response)).error, /PI_SANDBOX_URL/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files maps sandbox failures and rejects malformed listings", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    {
      error: new SandboxRequestError("Path outside the workspace: /etc", 400),
      status: 400,
      message: /outside the workspace/,
    },
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    {
      error: new SandboxRequestError("サンドボックス (http://x) に接続できません: ECONNREFUSED", 502),
      status: 502,
      message: /接続できません/,
    },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles(item.error);
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.app.request("/api/files?path=../../etc");
      assert.equal(response.status, item.status, item.error.message);
      assert.match((await jsonBody(response)).error, item.message);
    } finally {
      await bff.close();
    }
  }

  // サンドボックスが契約外の応答を返した場合は 502 (一覧として信用しない)
  const malformed = stubFiles({
    path: ".",
    entries: [{ name: "sock", type: "socket" } as never],
    truncated: false,
  });
  const bff = await createBffApp({
    cwd: "/tmp/project",
    sessionStoreDir: null,
    pi: null,
    workspace: malformed.workspace,
  });
  try {
    const response = await bff.app.request("/api/files");
    assert.equal(response.status, 502);
    assert.match((await jsonBody(response)).error, /不正/);
  } finally {
    await bff.close();
  }
});

test("DELETE /api/files deletes through the sandbox and returns 204 without a body", async () => {
  const { workspace, deleted, deletedDirs } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files?path=uploads%2Fphoto.png", { method: "DELETE" });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
    assert.deepEqual(deleted, ["uploads/photo.png"]);
    assert.deepEqual(deletedDirs, [], "recursive なしでディレクトリ削除を呼んでいる");

    // path を省略した場合は root 相当を渡し、検証はサンドボックスに任せる
    assert.equal((await bff.app.request("/api/files", { method: "DELETE" })).status, 204);
    assert.deepEqual(deleted, ["uploads/photo.png", ""]);
  } finally {
    await bff.close();
  }
});

test("DELETE /api/files delegates recursive=true to the sandbox directory delete", async () => {
  const { workspace, deleted, deletedDirs } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files?path=dir%2Fsub&recursive=true", { method: "DELETE" });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
    assert.deepEqual(deletedDirs, ["dir/sub"]);
    assert.deepEqual(deleted, [], "recursive=true でファイル削除を呼んではいけない");

    // path を省略した場合も recursive の指定はそのままサンドボックスへ渡す
    assert.equal((await bff.app.request("/api/files?recursive=true", { method: "DELETE" })).status, 204);
    assert.deepEqual(deletedDirs, ["dir/sub", ""]);
  } finally {
    await bff.close();
  }
});

test("DELETE /api/files rejects recursive values that are not exactly true, without deleting", async () => {
  const { workspace, deleted, deletedDirs } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const queries = [
      "/api/files?path=dir&recursive=false",
      "/api/files?path=dir&recursive=1",
      "/api/files?path=dir&recursive=TRUE",
      "/api/files?path=dir&recursive=",
      "/api/files?path=dir&recursive=true&recursive=true",
      "/api/files?path=dir&recursive=true&recursive=false",
    ];
    for (const url of queries) {
      const response = await bff.app.request(url, { method: "DELETE" });
      assert.equal(response.status, 400, url);
      assert.match((await jsonBody(response)).error, /recursive/, url);
    }
    assert.deepEqual(deleted, [], "不正な recursive でファイル削除を呼んでいる");
    assert.deepEqual(deletedDirs, [], "不正な recursive でディレクトリ削除を呼んでいる");
  } finally {
    await bff.close();
  }
});

test("DELETE /api/files answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    for (const url of ["/api/files?path=uploads%2Fphoto.png", "/api/files?path=dir&recursive=true"]) {
      const response = await bff.app.request(url, { method: "DELETE" });
      assert.equal(response.status, 503, url);
      const body = await jsonBody(response);
      assert.match(body.error, /PI_SANDBOX_URL/, url);
      assert.match(body.error, /PI_SANDBOX_TOKEN/, url);
    }
  } finally {
    await bff.close();
  }
});

test("DELETE /api/files maps sandbox failures", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    {
      error: new SandboxRequestError("Path outside the workspace: /etc", 400),
      status: 400,
      message: /outside the workspace/,
    },
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    {
      error: new SandboxRequestError("Symbolic links cannot be deleted: /workspace/link", 400),
      status: 400,
      message: /Symbolic links cannot be deleted/,
    },
    {
      error: new SandboxRequestError("Directory is not empty: /workspace/dir", 400),
      status: 400,
      message: /not empty/,
    },
    {
      error: new SandboxRequestError("サンドボックス (http://x) に接続できません: ECONNREFUSED", 502),
      status: 502,
      message: /接続できません/,
    },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles();
    workspace.deleteFile = async () => {
      throw item.error;
    };
    workspace.deleteDirectory = async () => {
      throw item.error;
    };
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      for (const url of ["/api/files?path=uploads%2Fphoto.png", "/api/files?path=dir&recursive=true"]) {
        const response = await bff.app.request(url, { method: "DELETE" });
        assert.equal(response.status, item.status, `${item.error.message} (${url})`);
        assert.match((await jsonBody(response)).error, item.message, url);
      }
    } finally {
      await bff.close();
    }
  }
});

test("POST /api/files/rename delegates the path and name and relays the new path", async () => {
  const { workspace, renamed } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/files/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "uploads/nested/photo.png", name: "shot.png" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await jsonBody(response), { path: "uploads/nested/shot.png", name: "shot.png" });
    assert.deepEqual(renamed, [{ path: "uploads/nested/photo.png", name: "shot.png" }]);
  } finally {
    await bff.close();
  }
});

test("POST /api/files/rename validates the body before touching the sandbox", async () => {
  const { workspace, renamed } = stubFiles();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
  try {
    const bodies = ["{}", '{"path":"a.txt"}', '{"path":1,"name":"b.txt"}', '{"path":"a.txt","name":null}'];
    for (const body of bodies) {
      const response = await bff.app.request("/api/files/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      assert.equal(response.status, 400, body);
      assert.match((await jsonBody(response)).error, /Invalid request body/, body);
    }
    // JSON として壊れている場合は既存の契約の文言
    const broken = await bff.app.request("/api/files/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    assert.equal(broken.status, 400);
    assert.match((await jsonBody(broken)).error, /valid JSON/);
    assert.deepEqual(renamed, [], "不正な body でサンドボックスへ要求している");
  } finally {
    await bff.close();
  }
});

test("POST /api/files/rename answers 503 when the sandbox is not configured", async () => {
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace: null });
  try {
    const response = await bff.app.request("/api/files/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "a.txt", name: "b.txt" }),
    });
    assert.equal(response.status, 503);
    assert.match((await jsonBody(response)).error, /PI_SANDBOX_URL/);
  } finally {
    await bff.close();
  }
});

test("POST /api/files/rename maps sandbox failures and rejects a malformed response", async () => {
  const cases: Array<{ error: Error; status: number; message: RegExp }> = [
    {
      error: new SandboxRequestError("Path outside the workspace: /etc", 400),
      status: 400,
      message: /outside the workspace/,
    },
    { error: new SandboxRequestError("Path not found: /workspace/nope", 404), status: 404, message: /Path not found/ },
    {
      error: new SandboxRequestError("Already exists: /workspace/b.txt", 409),
      status: 409,
      message: /Already exists/,
    },
    {
      error: new SandboxRequestError("Symbolic links cannot be renamed: /workspace/link", 400),
      status: 400,
      message: /Symbolic links cannot be renamed/,
    },
    {
      error: new SandboxRequestError("サンドボックス (http://x) に接続できません: ECONNREFUSED", 502),
      status: 502,
      message: /接続できません/,
    },
    { error: new Error("unexpected"), status: 502, message: /unexpected/ },
  ];
  for (const item of cases) {
    const { workspace } = stubFiles();
    workspace.renameEntry = async () => {
      throw item.error;
    };
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null, workspace });
    try {
      const response = await bff.app.request("/api/files/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "a.txt", name: "b.txt" }),
      });
      assert.equal(response.status, item.status, item.error.message);
      assert.match((await jsonBody(response)).error, item.message);
    } finally {
      await bff.close();
    }
  }

  // サンドボックスが契約外の応答を返した場合は 502 (改名後のパスとして信用しない)
  const malformed = stubFiles();
  malformed.workspace.renameEntry = async () => ({ path: 1, name: "b.txt" }) as never;
  const bff = await createBffApp({
    cwd: "/tmp/project",
    sessionStoreDir: null,
    pi: null,
    workspace: malformed.workspace,
  });
  try {
    const response = await bff.app.request("/api/files/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "a.txt", name: "b.txt" }),
    });
    assert.equal(response.status, 502);
    assert.match((await jsonBody(response)).error, /不正/);
  } finally {
    await bff.close();
  }
});

test("GET /api/files builds its client from PI_SANDBOX_URL and PI_SANDBOX_TOKEN", async () => {
  const previous = { url: process.env.PI_SANDBOX_URL, token: process.env.PI_SANDBOX_TOKEN };
  // 到達できない URL を指定し、env から生成したクライアントが使われることだけを見る
  process.env.PI_SANDBOX_URL = "http://127.0.0.1:9";
  process.env.PI_SANDBOX_TOKEN = "env-sandbox-token-0123456789";
  try {
    const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: null });
    try {
      const response = await bff.app.request("/api/files");
      assert.equal(response.status, 502);
      assert.match((await jsonBody(response)).error, /接続できません/);
    } finally {
      await bff.close();
    }
  } finally {
    if (previous.url === undefined) delete process.env.PI_SANDBOX_URL;
    else process.env.PI_SANDBOX_URL = previous.url;
    if (previous.token === undefined) delete process.env.PI_SANDBOX_TOKEN;
    else process.env.PI_SANDBOX_TOKEN = previous.token;
  }
});
