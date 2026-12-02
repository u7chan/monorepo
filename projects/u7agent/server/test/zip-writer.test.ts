// server/src/sandbox/zip.ts（ストリーミング ZIP ライタ）。`unzip` はホストにも CI にも無いため、
// test/zip-reader.ts の自前パーサで中央ディレクトリ・ローカルヘッダ・data descriptor を検証する。
// 実ファイルを読むので、一時ディレクトリに作って createZipStream へ渡す。

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Readable } from "node:stream";
import { crc32, createZipStream, zipCompressionFor, type ZipEntry } from "../src/sandbox/zip";
import { extractZipEntry, openZipEntryStream, readZipArchive } from "../src/sandbox/zip-read";
import { parseZip } from "./zip-reader";

function makeRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pi-zip-${prefix}-`));
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** 名前 → 内容のファイルを作り、ZIP へ入れるエントリを返す */
function writeEntries(root: string, files: Record<string, string>, mtime: Date): ZipEntry[] {
  return Object.entries(files).map(([name, content]) => {
    const source = join(root, name.replaceAll("/", "__"));
    writeFileSync(source, content);
    return { name, source, mtime };
  });
}

test("crc32 は既知のベクタと一致し、分割した入力でも継続できる", () => {
  const value = Buffer.from("123456789");
  assert.equal(crc32(value), 0xcbf43926);
  // 前回の戻り値を seed に渡すと、結合した入力と同じ値になる
  assert.equal(crc32(value.subarray(5), crc32(value.subarray(0, 5))), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test("zipCompressionFor は既存の圧縮形式だけ store にする", () => {
  for (const name of ["a.png", "photo.JPG", "docs/report.pdf", "vendor/bundle.zip", "font.woff2", "song.mp3"]) {
    assert.equal(zipCompressionFor(name), "store", name);
  }
  for (const name of ["main.ts", "README", ".gitignore", "Makefile", "data.json", "a.tar"]) {
    assert.equal(zipCompressionFor(name), "deflate", name);
  }
});

test("ファイル / 空ファイル / 空ディレクトリ / 日本語名を書ける", async () => {
  const root = makeRoot("files");
  // DOS 時刻は 2 秒粒度。ファイル側の mtime は偶数秒にして丸めなしで一致させる
  const mtime = new Date(2024, 4, 6, 16, 8, 10);
  const entries: ZipEntry[] = [
    ...writeEntries(
      root,
      {
        "hello.txt": "hello zip",
        "zero.txt": "",
        "image.png": "not really a png",
        "日本語 名前.txt": "こんにちは",
      },
      mtime,
    ),
    // ディレクトリは末尾 `/` のエントリだけ（内容は持たない）
    { name: "empty/", mtime },
  ];
  const parsed = parseZip(await collect(createZipStream(entries)));
  assert.deepEqual(
    parsed.map((entry) => entry.name),
    ["hello.txt", "zero.txt", "image.png", "日本語 名前.txt", "empty/"],
  );

  const byName = new Map(parsed.map((entry) => [entry.name, entry]));
  assert.equal(byName.get("hello.txt")?.data.toString("utf8"), "hello zip");
  assert.equal(byName.get("zero.txt")?.data.length, 0);
  assert.equal(byName.get("日本語 名前.txt")?.data.toString("utf8"), "こんにちは");
  assert.equal(byName.get("empty/")?.size, 0);
  assert.equal(byName.get("empty/")?.data.length, 0);

  // 拡張子で store / deflate を選ぶ
  assert.equal(byName.get("image.png")?.method, 0);
  assert.equal(byName.get("hello.txt")?.method, 8);

  for (const entry of parsed) {
    assert.equal(entry.localFlags, entry.flags, `${entry.name}: ローカルと中央で flags が違う`);
    assert.ok(entry.descriptorMatches, `${entry.name}: data descriptor が中央ディレクトリと一致しない`);
    assert.ok(entry.crcMatches, `${entry.name}: CRC またはサイズが本文と一致しない`);
    // エントリの更新時刻は渡した mtime を DOS 時刻へ写したもの（ローカル解釈・2 秒粒度）
    assert.equal(entry.mtime.getTime(), mtime.getTime(), `${entry.name}: mtime が渡した値と違う`);
    // bit 3 (data descriptor) と bit 11 (UTF-8 名) を立てる
    assert.equal(entry.flags & 0x0008, 0x0008, `${entry.name}: data descriptor の bit が無い`);
    assert.equal(entry.flags & 0x0800, 0x0800, `${entry.name}: UTF-8 の bit が無い`);
  }
});

test("1980 年以前の mtime は年だけ 1980 へ丸める（月日と時刻はそのまま）", async () => {
  const root = makeRoot("dos-epoch");
  const entries = writeEntries(root, { "old.txt": "old" }, new Date(1975, 5, 6, 7, 8, 10));
  const parsed = parseZip(await collect(createZipStream(entries)));
  assert.equal(parsed[0].mtime.getTime(), new Date(1980, 5, 6, 7, 8, 10).getTime());
});

test("64 KiB を超えるファイルも分割してストリームできる", async () => {
  const root = makeRoot("stream");
  // 圧縮が効かないバイト列にして、複数チャンクの deflate とサイズ計算を通す
  const content = Buffer.alloc(200 * 1024);
  for (let index = 0; index < content.length; index += 1) content[index] = (index * 31) % 251;
  const source = join(root, "blob.bin");
  writeFileSync(source, content);

  const parsed = parseZip(await collect(createZipStream([{ name: "blob.bin", source }])));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].size, content.length);
  assert.ok(parsed[0].data.equals(content), "本文が元のバイト列と一致しない");
  assert.ok(parsed[0].crcMatches, "複数チャンクの CRC が壊れている");
  assert.ok(parsed[0].compressedSize > 0);
});

test("空のエントリ一覧でも読めるアーカイブになる", async () => {
  const archive = await collect(createZipStream([]));
  assert.deepEqual(parseZip(archive), []);
  assert.equal(archive.readUInt32LE(archive.length - 22), 0x06054b50);
});

test("存在しないファイルはストリームの途中で失敗する（壊れた zip を成功にしない）", async () => {
  const root = makeRoot("missing");
  const entries: ZipEntry[] = [
    ...writeEntries(root, { "ok.txt": "ok" }, new Date(2024, 4, 6, 16, 8, 10)),
    { name: "gone.txt", source: join(root, "does-not-exist.txt") },
  ];
  await assert.rejects(collect(createZipStream(entries)));
});

test("data で渡した内容は一時ファイル無しで書き、readZipArchive で読み戻せる", async () => {
  const root = makeRoot("data");
  const archive = join(root, "bundle.zip");
  const payload = Buffer.from(JSON.stringify({ prompts: [{ id: "p-1", label: "見出し", prompt: "本文" }] }), "utf8");
  const bytes = await collect(
    createZipStream([
      { name: "manifest.json", data: Buffer.from('{"app":"u7agent"}') },
      { name: "prompts.json", data: payload },
    ]),
  );
  writeFileSync(archive, bytes);

  const read = await readZipArchive(archive, { maxBytes: 1024 * 1024, maxEntries: 10 });
  assert.deepEqual(
    read.entries.map((entry) => entry.name),
    ["manifest.json", "prompts.json"],
  );
  const entry = read.entries.find((item) => item.name === "prompts.json");
  assert.ok(entry);
  assert.equal(entry.size, payload.length);

  const target = join(root, "prompts.out.json");
  const extracted = await extractZipEntry({ archive, entry, target, dataLimit: read.dataLimit });
  assert.equal(extracted.size, payload.length);
  assert.equal(readFileSync(target, "utf8"), payload.toString("utf8"));
});

async function* asyncEntries(entries: readonly ZipEntry[]): AsyncGenerator<ZipEntry> {
  for (const entry of entries) {
    // 生成側が非同期でも、消費の速度に合わせて 1 件ずつ受け取れる
    await new Promise((resolve) => setImmediate(resolve));
    yield entry;
  }
}

test("AsyncIterable のエントリと stream の口から書ける", async () => {
  const entries: ZipEntry[] = [
    { name: "dir/", mtime: new Date(2024, 0, 2, 3, 4, 6) },
    { name: "dir/a.txt", stream: () => Readable.from([Buffer.from("hello "), Buffer.from("stream")]) },
    { name: "dir/b.txt", data: new TextEncoder().encode("data") },
  ];
  const parsed = parseZip(await collect(createZipStream(asyncEntries(entries))));
  assert.deepEqual(
    parsed.map((entry) => [entry.name, entry.data.toString("utf8"), entry.crcMatches, entry.descriptorMatches]),
    [
      ["dir/", "", true, true],
      ["dir/a.txt", "hello stream", true, true],
      ["dir/b.txt", "data", true, true],
    ],
  );
});

test("stream の口が途中で失敗したらストリームも失敗する", async () => {
  const failing = () =>
    new Readable({
      read() {
        this.destroy(new Error("broken source"));
      },
    });
  await assert.rejects(collect(createZipStream([{ name: "a.txt", stream: failing }])));
});

test("件数と内容バイト数の上限を送出中に数え、越えたら 413 で打ち切る", async () => {
  const many = Array.from({ length: 3 }, (_, index) => ({ name: `d${index}/` }));
  await assert.rejects(collect(createZipStream(many, { maxEntries: 2 })), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 413);
    return true;
  });

  const big = [
    { name: "a.bin", data: new Uint8Array(10) },
    { name: "b.bin", data: new Uint8Array(10) },
  ];
  await assert.rejects(collect(createZipStream(big, { maxBytes: 15 })), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 413);
    return true;
  });
  // 上限ちょうどは通る
  const parsed = parseZip(await collect(createZipStream(big, { maxBytes: 20 })));
  assert.equal(parsed.length, 2);
});

test("Zip64 を書かない境界 (65,534 件) を越える前に打ち切る", async () => {
  async function* directories(count: number): AsyncGenerator<ZipEntry> {
    for (let index = 0; index < count; index += 1) yield { name: `d/${index}/` };
  }
  // 65,535 件目で初めて失敗する (65,534 件までは EOCD が Zip64 の目印 0xffff にならない)
  await assert.rejects(collect(createZipStream(directories(0xffff))), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 413);
    assert.match((error as Error).message, /max 65534/);
    return true;
  });
});

test("readZipArchive は DOS 時刻を mtime に読み、openZipEntryStream は展開結果をファイルを介さず返す", async () => {
  const root = makeRoot("stream-read");
  const mtime = new Date(2024, 4, 6, 7, 8, 10);
  const big = "0123456789".repeat(50_000);
  const entries = writeEntries(root, { "a.txt": "hello", "big.txt": big, "empty.txt": "" }, mtime);
  const archive = join(root, "out.zip");
  writeFileSync(archive, await collect(createZipStream(entries)));

  const read = await readZipArchive(archive, { maxBytes: 10_000_000, maxEntries: 100 });
  const byName = new Map(read.entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.get("a.txt")?.mtime?.getTime(), mtime.getTime());

  for (const [name, expected] of [
    ["a.txt", "hello"],
    ["big.txt", big],
    ["empty.txt", ""],
  ] as const) {
    const entry = byName.get(name);
    assert.ok(entry);
    const stream = openZipEntryStream({ archive, entry, dataLimit: read.dataLimit });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    assert.equal(Buffer.concat(chunks).toString("utf8"), expected, name);
  }
});

test("openZipEntryStream は本文が壊れていたらストリームを失敗させる", async () => {
  const root = makeRoot("stream-corrupt");
  const entries = writeEntries(root, { "a.txt": "hello world" }, new Date(2024, 0, 1, 0, 0, 0));
  const bytes = Buffer.from(await collect(createZipStream(entries)));
  const archive = join(root, "bad.zip");
  const read = await (async () => {
    writeFileSync(archive, bytes);
    return readZipArchive(archive, { maxBytes: 1_000_000, maxEntries: 10 });
  })();
  const entry = read.entries[0];
  assert.ok(entry);
  // store ではなく deflate なので、本文 (ローカルヘッダの直後) の 1 バイトを書き換えると展開か CRC が失敗する
  bytes[30 + entry.name.length + 1] ^= 0xff;
  writeFileSync(archive, bytes);
  await assert.rejects(async () => {
    for await (const _chunk of openZipEntryStream({ archive, entry, dataLimit: read.dataLimit })) {
      // 読み切るまで検証される
    }
  });
});
