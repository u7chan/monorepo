// scripts/u7agent-office の契約を検証する。入口は実物を実行し、soffice / pdfinfo / pdftoppm だけを偽物に差し替えて、
// stdout・出力ファイル・終了コード・同時実行を観測する (LibreOffice 本体は test ステージに無い)。
// 実物の LibreOffice での描画・再計算は、イメージの自己診断 (--self-test) と受入で確かめる。

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("../../scripts/u7agent-office", import.meta.url));

const FAKE_SOFFICE = `#!/bin/bash
echo "soffice LC_ALL=\${LC_ALL:-} LANG=\${LANG:-} FONTCONFIG_FILE=\${FONTCONFIG_FILE:-} ARGS=$*" >> "$FAKE_LOG"
echo "start $(date +%s%N)" >> "$FAKE_LOG.time"
for arg in "$@"; do
  case "$arg" in -env:UserInstallation=file://*) cat "\${arg#-env:UserInstallation=file://}/user/registrymodifications.xcu" >> "$FAKE_LOG.xcu" 2>/dev/null ;; esac
done
if [ -n "\${FAKE_SWAP_LINK:-}" ]; then ln -s "\${FAKE_SWAP_LINK#*:}" "\${FAKE_SWAP_LINK%%:*}"; fi
if [ -n "\${FAKE_CHMOD_PARENT:-}" ]; then chmod 555 "$FAKE_CHMOD_PARENT"; fi
case "\${FAKE_SOFFICE_MODE:-ok}" in
  fail) echo "soffice boom" >&2; exit 3 ;;
  sleep) sleep 5; exit 0 ;;
  silent) exit 0 ;;
esac
fmt=""; outdir=""; prev=""; last=""
for arg in "$@"; do
  case "$prev" in --convert-to) fmt="\${arg%%:*}" ;; --outdir) outdir="$arg" ;; esac
  prev="$arg"; last="$arg"
done
if [ -n "$(LC_ALL=C; printf '%s' "$last" | tr -d ' -~')" ]; then echo "Error: source file could not be loaded" >&2; exit 1; fi
stem="$(basename "$last")"; stem="\${stem%.*}"
sleep "\${FAKE_SOFFICE_HOLD:-0}"
printf 'converted:%s' "$fmt" > "$outdir/$stem.$fmt"
if [ -n "\${FAKE_MOVE_WORK:-}" ]; then
  work="\${outdir%/*}"
  /bin/mv "$work" "$work.moved"; /bin/mkdir "$work"; printf 'x' > "$work/data"
fi
echo "end $(date +%s%N)" >> "$FAKE_LOG.time"
`;

const FAKE_PDFINFO = `#!/bin/bash
case "\${FAKE_PDFINFO_MODE:-ok}" in
  fail) echo "pdfinfo boom" >&2; exit 1 ;;
  sleep) sleep 5 ;;
  stubborn) trap '' TERM; end=$((SECONDS + 5)); while [ "$SECONDS" -lt "$end" ]; do :; done ;;
  orphan) ( trap '' TERM; exec sleep 30 ) & echo $! > "$FAKE_ORPHAN_PID"; trap 'exit 0' TERM; wait ;;
  garbage) echo "Pages: abc"; exit 0 ;;
esac
echo "Title: x"
echo "Pages: \${FAKE_PAGES:-3}"
`;

// 実物の pdftoppm は総ページ数の桁数で番号を 0 埋めする
const FAKE_PDFTOPPM = `#!/bin/bash
echo "pdftoppm ARGS=$*" >> "$FAKE_LOG"
case "\${FAKE_PDFTOPPM_MODE:-ok}" in
  fail) echo "pdftoppm boom" >&2; exit 1 ;;
  code7) echo "pdftoppm code7" >&2; exit 7 ;;
  sleep) sleep 5; exit 0 ;;
esac
first=1; last=1; single=0
while [ $# -gt 2 ]; do
  case "$1" in -f) first="$2"; shift 2 ;; -l) last="$2"; shift 2 ;; -r) shift 2 ;; -singlefile) single=1; shift ;; *) shift ;; esac
done
prefix="$2"
if [ "$single" = 1 ]; then printf 'png' > "$prefix.png"; exit 0; fi
width=\${#FAKE_PAGES}
for ((i = first; i <= last; i++)); do
  printf -v n "%0\${width}d" "$i"
  case "\${FAKE_PDFTOPPM_MODE:-ok}" in
    zero) ;;
    empty) : > "$prefix-$n.png" ;;
    *) printf 'png%s' "$i" > "$prefix-$n.png" ;;
  esac
done
`;

// 全枚数の衝突検査と保存の間に走る \`mkdir -p .\` で、宛先を横取りする
const FAKE_MKDIR_RACE = `#!/bin/bash
if [ "$*" = "-p ." ] && [ -n "\${FAKE_RACE_TARGET:-}" ]; then printf 'rival' > "$FAKE_RACE_TARGET"; fi
exec /bin/mkdir "$@"
`;

// 保存は 1 枚ずつ「一時ファイルへ写す → rename」なので、1 枚目を写す時点は 1 枚目の公開の前、
// 2 枚目を写す時点は 1 枚目の公開が済んだ直後になる。cat の引数で、どの PNG を写しているかを見分ける。
const FAKE_CAT_RIVAL = `#!/bin/bash
/bin/cat "$@"
rc=$?
case "$*" in
  *pages/p-1.png)
    if [ -n "\${FAKE_RIVAL_ON_PAGE1:-}" ]; then printf 'rival1' > "$FAKE_RIVAL_ON_PAGE1"; fi
    ;;
  *pages/p-2.png)
    if [ -n "\${FAKE_RIVAL_REPLACE:-}" ]; then rm -f "$FAKE_RIVAL_REPLACE-1.png"; printf 'rival1' > "$FAKE_RIVAL_REPLACE-1.png"; fi
    if [ -n "\${FAKE_RIVAL_PAGE2:-}" ]; then printf 'rival2' > "$FAKE_RIVAL_PAGE2"; fi
    if [ -n "\${FAKE_RIVAL_FIFO2:-}" ]; then mkfifo "$FAKE_RIVAL_FIFO2"; fi
    if [ -n "\${FAKE_RIVAL_LOCKDIR:-}" ]; then chmod "\${FAKE_RIVAL_LOCKMODE:-555}" "$FAKE_RIVAL_LOCKDIR"; fi
    if [ -n "\${FAKE_CAT_FAIL_PAGE2:-}" ]; then printf 'par'; exit 1; fi
    ;;
esac
exit $rc
`;

const FAKE_PDFFONTS = `#!/bin/bash
echo "name                                 type              encoding         emb sub uni object ID"
if [ "\${FAKE_PDFFONTS_MODE:-ok}" = nojp ]; then echo "ABCDEF+NotoSansCJKsc-Regular Type 1 Builtin yes yes yes 27 0"; else echo "ABCDEF+NotoSansCJKjp-Regular Type 1 Builtin yes yes yes 27 0"; fi
`;

// 公開 (rename) の直前に、親の権限を落とす。
const FAKE_MV = `#!/bin/bash
if [ -n "\${FAKE_REVOKE_DIR:-}" ]; then chmod "\${FAKE_REVOKE_MODE:-000}" "$FAKE_REVOKE_DIR"; fi
exec /bin/mv "$@"
`;

// 1 枚目の公開の確認 (宛先の stat) の直後に、保存先のディレクトリを別の場所へ移し、同名のリンクを置く。
const FAKE_STAT_SWAP = `#!/bin/bash
/bin/stat "$@"
rc=$?
case "$*" in
  *page-1.png*)
    if [ -n "\${FAKE_STAT_SWAP_DIR:-}" ] && [ ! -e "$FAKE_LOG.swapped" ]; then
      : > "$FAKE_LOG.swapped"
      /bin/mv "$FAKE_STAT_SWAP_DIR" "$FAKE_STAT_SWAP_DIR.moved"
      ln -s "$FAKE_STAT_SWAP_TO" "$FAKE_STAT_SWAP_DIR"
    fi
    ;;
esac
exit $rc
`;

const FAKE_RM_FAILS = `#!/bin/bash
echo "rm: cannot remove: Permission denied" >&2
exit 1
`;

// 入口が使う外部コマンド。コマンド不在のテストでは、ここから対象だけを外した PATH を作る。
const TOOLS = [
  "bash",
  "env",
  "flock",
  "timeout",
  "mktemp",
  "rm",
  "mv",
  "cat",
  "stat",
  "mkdir",
  "basename",
  "dirname",
  "realpath",
  "rmdir",
  "awk",
  "find",
  "sort",
  "grep",
  "sleep",
  "date",
];

interface Workspace {
  root: string;
  bin: string;
  cwd: string;
  tmp: string;
  log: string;
}

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

function which(tool: string): string {
  const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  assert.ok(found, `${tool} がテスト環境に無い`);
  return found;
}

async function installFake(bin: string, name: string, body: string): Promise<void> {
  await writeFile(join(bin, name), body, { mode: 0o755 });
}

async function withWorkspace(run: (ws: Workspace) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "u7agent-office-"));
  try {
    const ws: Workspace = {
      root,
      bin: join(root, "bin"),
      cwd: join(root, "cwd"),
      tmp: join(root, "tmp"),
      log: join(root, "fake.log"),
    };
    await mkdir(ws.bin);
    await mkdir(ws.cwd);
    await mkdir(ws.tmp);
    await installFake(ws.bin, "soffice", FAKE_SOFFICE);
    await installFake(ws.bin, "pdfinfo", FAKE_PDFINFO);
    await installFake(ws.bin, "pdftoppm", FAKE_PDFTOPPM);
    await installFake(ws.bin, "pdffonts", FAKE_PDFFONTS);
    await writeFile(join(ws.cwd, "book.xlsx"), "original");
    await run(ws);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function envFor(ws: Workspace, extra: Record<string, string> = {}, path?: string): NodeJS.ProcessEnv {
  return {
    PATH: path ?? `${ws.bin}:${process.env.PATH ?? ""}`,
    HOME: ws.root,
    U7AGENT_OFFICE_TMPDIR: ws.tmp,
    U7AGENT_OFFICE_FONTCONFIG: join(ws.root, "fonts.conf"),
    FAKE_LOG: ws.log,
    ...extra,
  };
}

function run(ws: Workspace, args: string[], extra: Record<string, string> = {}, path?: string): Result {
  const result = spawnSync("bash", [ENTRY, ...args], { cwd: ws.cwd, env: envFor(ws, extra, path), encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runAsync(ws: Workspace, args: string[], extra: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn("bash", [ENTRY, ...args], { cwd: ws.cwd, env: envFor(ws, extra) });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** 指定した道具だけを外した、最小の PATH を作る */
async function pathWithout(ws: Workspace, ...missing: string[]): Promise<string> {
  const dir = join(ws.root, "minbin");
  await mkdir(dir, { recursive: true });
  for (const tool of TOOLS) await symlink(which(tool), join(dir, tool));
  for (const name of ["soffice", "pdfinfo", "pdftoppm", "pdffonts"]) {
    if (!missing.includes(name)) await symlink(join(ws.bin, name), join(dir, name));
  }
  return dir;
}

async function workDirs(ws: Workspace): Promise<string[]> {
  return (await readdir(ws.tmp)).filter((name) => /^u7agent-office\.[A-Za-z0-9]{6}(\.lock)?$/.test(name));
}

async function exists(path: string): Promise<boolean> {
  return readFile(path).then(
    () => true,
    () => false,
  );
}

/** 所有マーカーが記録する、領域の識別子 (dev:inode) */
async function markerFor(dir: string): Promise<string> {
  const info = await stat(dir, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

/** 作業ディレクトリのロックを、別プロセスが終了まで持っている状態を作る (使用中の領域の再現) */
async function holdLock(lockPath: string, seconds: number): Promise<ChildProcess> {
  const holder = spawn("bash", ["-c", `exec 9<"$1"; flock 9; echo held; exec sleep ${seconds}`, "holder", lockPath], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  await new Promise<void>((resolve) => holder.stdout?.once("data", () => resolve()));
  return holder;
}

test("png は保存した PNG の cwd 相対パスを 1 行ずつ出し、作業ディレクトリを残さない", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["png", "book.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "book-1.png\nbook-2.png\nbook-3.png\n");
    assert.equal(await readFile(join(ws.cwd, "book-2.png"), "utf8"), "png2");
    assert.deepEqual(await workDirs(ws), []);
  });
});

test("png の prefix は cwd 配下の相対パスで、親ディレクトリも作る", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["png", "book.xlsx", "shots/day1"]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "shots/day1-1.png\nshots/day1-2.png\nshots/day1-3.png\n");
  });
});

test("png の prefix に絶対パスや .. は使えず、何も書かずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    for (const prefix of [join(ws.root, "abs"), "../up", "a/../b", "dir/"]) {
      const result = run(ws, ["png", "book.xlsx", prefix]);
      assert.equal(result.status, 2, `${prefix}: ${result.stderr}`);
    }
    assert.deepEqual((await readdir(ws.cwd)).sort(), ["book.xlsx"]);
    assert.equal(await exists(ws.log), false, "変換まで進まない");
  });
});

test("png は出力が 1 枚でも既にあれば、既存のファイルを変えず何も書かずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    await writeFile(join(ws.cwd, "book-1.png"), "keep1");
    const first = run(ws, ["png", "book.xlsx"]);
    assert.equal(first.status, 2);
    assert.equal(await exists(ws.log), false, "1 枚目の衝突は変換の前に弾く");

    await rm(join(ws.cwd, "book-1.png"));
    await writeFile(join(ws.cwd, "book-3.png"), "keep3");
    const later = run(ws, ["png", "book.xlsx"]);
    assert.equal(later.status, 2);
    assert.match(later.stderr, /book-3\.png/);
    assert.equal(await readFile(join(ws.cwd, "book-3.png"), "utf8"), "keep3");
    assert.equal(await exists(join(ws.cwd, "book-1.png")), false, "途中まで書かない");
    assert.deepEqual(await workDirs(ws), []);
  });
});

test("png は PNG が 0 枚、または空ファイルだけのとき、変換の失敗として 1 で終わる", async () => {
  await withWorkspace(async (ws) => {
    for (const mode of ["zero", "empty"]) {
      const result = run(ws, ["png", "book.xlsx"], { FAKE_PDFTOPPM_MODE: mode });
      assert.equal(result.status, 1, `${mode}: ${result.stderr}`);
      assert.equal(result.stdout, "");
    }
    assert.deepEqual((await readdir(ws.cwd)).sort(), ["book.xlsx"]);
  });
});

test("png は総ページ数が上限ちょうどなら警告せず、超えると先頭だけ保存して警告し 0 で終わる", async () => {
  await withWorkspace(async (ws) => {
    const exact = run(ws, ["png", "book.xlsx", "exact"], { U7AGENT_OFFICE_MAX_PAGES: "3", FAKE_PAGES: "3" });
    assert.equal(exact.status, 0, exact.stderr);
    assert.equal(exact.stdout, "exact-1.png\nexact-2.png\nexact-3.png\n");
    assert.equal(exact.stderr, "");

    const over = run(ws, ["png", "book.xlsx", "over"], { U7AGENT_OFFICE_MAX_PAGES: "3", FAKE_PAGES: "4" });
    assert.equal(over.status, 0, over.stderr);
    assert.equal(over.stdout, "over-1.png\nover-2.png\nover-3.png\n");
    assert.match(over.stderr, /総ページ数 4 のうち、先頭の 3 ページだけ/);
    assert.equal(await exists(join(ws.cwd, "over-4.png")), false);
  });
});

test("soffice / pdfinfo / pdftoppm は、それぞれの期限切れと失敗が 1、出力なしや数値でないページ数も 1 になる", async () => {
  await withWorkspace(async (ws) => {
    const cases: Array<[string, Record<string, string>, RegExp]> = [
      ["soffice の期限切れ", { FAKE_SOFFICE_MODE: "sleep" }, /soffice が期限/],
      ["pdfinfo の期限切れ", { FAKE_PDFINFO_MODE: "sleep" }, /pdfinfo が期限/],
      ["pdftoppm の期限切れ", { FAKE_PDFTOPPM_MODE: "sleep" }, /pdftoppm が期限/],
      ["soffice の失敗", { FAKE_SOFFICE_MODE: "fail" }, /soffice boom/],
      ["pdfinfo の失敗", { FAKE_PDFINFO_MODE: "fail" }, /pdfinfo boom/],
      ["pdftoppm の失敗", { FAKE_PDFTOPPM_MODE: "fail" }, /pdftoppm boom/],
      ["soffice が exit 0 で出力を作らない", { FAKE_SOFFICE_MODE: "silent" }, /変換結果ができませんでした/],
      ["総ページ数が数値でない", { FAKE_PDFINFO_MODE: "garbage" }, /総ページ数を取得できませんでした/],
    ];
    for (const [label, extra, message] of cases) {
      const result = run(ws, ["png", "book.xlsx"], { U7AGENT_OFFICE_TIMEOUT: "0.5", ...extra });
      assert.equal(result.status, 1, `${label}: ${result.stderr}`);
      assert.match(result.stderr, message, label);
      assert.equal(result.stdout, "", label);
      assert.deepEqual(await workDirs(ws), [], `${label}: 作業ディレクトリが残る`);
    }
  });
});

test("soffice / pdfinfo / pdftoppm が無いときは 2 で終わり、何も書かない", async () => {
  await withWorkspace(async (ws) => {
    for (const missing of ["soffice", "pdfinfo", "pdftoppm"]) {
      const result = run(ws, ["png", "book.xlsx"], {}, await pathWithout(ws, missing));
      assert.equal(result.status, 2, `${missing}: ${result.stderr}`);
      assert.match(result.stderr, new RegExp(`${missing} が見つかりません`));
      await rm(join(ws.root, "minbin"), { recursive: true });
    }
    const recalc = run(ws, ["recalc", "book.xlsx"], {}, await pathWithout(ws, "soffice"));
    assert.equal(recalc.status, 2, recalc.stderr);
    assert.deepEqual(await workDirs(ws), []);
  });
});

test("recalc は既定名の xlsx を書き、元のファイルは変えない", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["recalc", "book.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "book.recalc.xlsx\n");
    assert.equal(await readFile(join(ws.cwd, "book.recalc.xlsx"), "utf8"), "converted:xlsx");
    assert.equal(await readFile(join(ws.cwd, "book.xlsx"), "utf8"), "original");
    assert.deepEqual(await workDirs(ws), []);
  });
});

test("recalc は xls / ods / 大文字の拡張子を受け付け、出力は指定した .xlsx に書く", async () => {
  await withWorkspace(async (ws) => {
    for (const name of ["old.xls", "sheet.ods", "UPPER.XLSX"]) {
      await writeFile(join(ws.cwd, name), "src");
      const result = run(ws, ["recalc", name, `out-${name.toLowerCase()}.xlsx`]);
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    }
    assert.equal(await readFile(join(ws.cwd, "out-old.xls.xlsx"), "utf8"), "converted:xlsx");
  });
});

test("recalc は入力と同じファイルや既存の出力を上書きせず、何も書かずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    const same = run(ws, ["recalc", "book.xlsx", "book.xlsx"]);
    assert.equal(same.status, 2);
    assert.match(same.stderr, /入力と同じファイル/);
    await symlink(join(ws.cwd, "book.xlsx"), join(ws.cwd, "alias.xlsx"));
    const alias = run(ws, ["recalc", "book.xlsx", "alias.xlsx"]);
    assert.equal(alias.status, 2);
    assert.match(alias.stderr, /入力と同じファイル/);
    assert.equal(await readFile(join(ws.cwd, "book.xlsx"), "utf8"), "original");

    await writeFile(join(ws.cwd, "book.recalc.xlsx"), "previous");
    const existing = run(ws, ["recalc", "book.xlsx"]);
    assert.equal(existing.status, 2);
    assert.equal(await readFile(join(ws.cwd, "book.recalc.xlsx"), "utf8"), "previous");
    assert.equal(await exists(ws.log), false, "衝突は変換の前に弾く");
  });
});

test("recalc は xlsx / xls / ods 以外の入力、.xlsx 以外の出力、無い出力先を 2 で拒否する", async () => {
  await withWorkspace(async (ws) => {
    await writeFile(join(ws.cwd, "data.csv"), "a,b");
    await writeFile(join(ws.cwd, "macro.xlsm"), "m");
    for (const args of [
      ["recalc", "data.csv"],
      ["recalc", "macro.xlsm"],
      ["recalc", "book.xlsx", "out.xls"],
      ["recalc", "book.xlsx", "nodir/out.xlsx"],
      ["recalc", "missing.xlsx"],
    ]) {
      const result = run(ws, args);
      assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    }
    assert.equal(await exists(ws.log), false);
  });
});

test("引数の過不足と未知のサブコマンドは 2 で拒否し、引数なしは使い方を出して 0 で終わる", async () => {
  await withWorkspace(async (ws) => {
    for (const args of [
      ["png"],
      ["png", "book.xlsx", "p", "extra"],
      ["recalc"],
      ["recalc", "book.xlsx", "o.xlsx", "extra"],
      ["--self-test", "extra"],
      ["bogus"],
    ]) {
      const result = run(ws, args);
      assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    }
    const bare = run(ws, []);
    assert.equal(bare.status, 0);
    assert.match(bare.stdout, /使い方/);
    for (const bad of ["0", "abc"]) {
      assert.equal(run(ws, ["png", "book.xlsx"], { U7AGENT_OFFICE_MAX_PAGES: bad }).status, 2, bad);
    }
  });
});

test("soffice には呼び出しごとの一意のプロファイルを /tmp 側へ向け、ロケールと fontconfig は soffice にだけ渡す", async () => {
  await withWorkspace(async (ws) => {
    run(ws, ["png", "book.xlsx", "a"]);
    run(ws, ["png", "book.xlsx", "b"]);

    const calls = (await readFile(ws.log, "utf8")).split("\n").filter((line) => line.startsWith("soffice "));
    assert.equal(calls.length, 2);
    const profiles = calls.map((line) => /-env:UserInstallation=file:\/\/(\S+)/.exec(line)?.[1]);
    assert.ok(profiles[0]?.startsWith(`${ws.tmp}/u7agent-office.`), "作業領域の下にある (HOME の下ではない)");
    assert.notEqual(profiles[0], profiles[1]);
    for (const line of calls) {
      assert.match(line, /LC_ALL=ja_JP\.UTF-8 LANG=ja_JP\.UTF-8/);
      assert.match(line, /FONTCONFIG_FILE=\S+fonts\.conf/);
    }
    assert.doesNotMatch(run(ws, ["png", "book.xlsx", "c"]).stderr, /setlocale/);
  });
});

test("同時に起動した変換は直列に走り、どちらも成功する", async () => {
  await withWorkspace(async (ws) => {
    const extra = { FAKE_SOFFICE_HOLD: "0.6" };
    const [a, b] = await Promise.all([
      runAsync(ws, ["png", "book.xlsx", "a"], extra),
      runAsync(ws, ["png", "book.xlsx", "b"], extra),
    ]);

    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    const order = (await readFile(`${ws.log}.time`, "utf8"))
      .trim()
      .split("\n")
      .map((line) => line.split(" ")[0]);
    assert.deepEqual(order, ["start", "end", "start", "end"], "重ならない");
  });
});

test("他の変換が終わらないまま待ちの期限が切れたら、3 で終わる", async () => {
  await withWorkspace(async (ws) => {
    const lock = join(ws.tmp, "u7agent-office.lock");
    await writeFile(lock, "");
    const holder = await holdLock(lock, 5);
    try {
      const result = run(ws, ["png", "book.xlsx"], { U7AGENT_OFFICE_LOCK_WAIT: "1" });

      assert.equal(result.status, 3, result.stderr);
      assert.match(result.stderr, /他の変換が 1 秒以内に終わりませんでした/);
      assert.deepEqual(await workDirs(ws), []);
    } finally {
      holder.kill("SIGKILL");
    }
  });
});

test("次の変換の開始時に、使用中でない古い作業ディレクトリだけを回収し、マーカーの無い領域には触らない", async () => {
  await withWorkspace(async (ws) => {
    const stale = join(ws.tmp, "u7agent-office.AAAAAA");
    const busy = join(ws.tmp, "u7agent-office.BBBBBB");
    const unknown = join(ws.tmp, "u7agent-office.CCCCCC");
    const empty = join(ws.tmp, "u7agent-office.DDDDDD");
    for (const dir of [stale, busy, unknown, empty]) await mkdir(dir);
    await writeFile(`${stale}.lock`, await markerFor(stale));
    await writeFile(join(stale, "profile"), "left over");
    await writeFile(`${busy}.lock`, await markerFor(busy));
    await writeFile(join(unknown, "note"), "マーカーが無い = 自分の領域か確認できない");
    const holder = await holdLock(`${busy}.lock`, 10);
    try {
      const result = run(ws, ["png", "book.xlsx"]);

      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(await workDirs(ws), [
        "u7agent-office.BBBBBB",
        "u7agent-office.BBBBBB.lock",
        "u7agent-office.CCCCCC",
        "u7agent-office.DDDDDD",
      ]);
    } finally {
      holder.kill("SIGKILL");
    }
  });
});

test("後片付けに失敗しても、本体の終了コードを保ち、警告を出して領域を次回の回収に残す", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "rm", FAKE_RM_FAILS);

    const failed = run(ws, ["png", "book.xlsx"], { FAKE_SOFFICE_MODE: "fail" });
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /次回の変換で回収します/);

    const rejected = run(ws, ["recalc", "book.xlsx", "book.xlsx"]);
    assert.equal(rejected.status, 2, "領域を作る前の拒否は 2 のまま");

    assert.equal((await workDirs(ws)).length, 2, "回収できなかった領域とマーカーは残る");
  });
});

test("soffice のプロファイルには、保存済みのキャッシュを信用せず常に再計算する設定が入っている", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["recalc", "book.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    const config = await readFile(`${ws.log}.xcu`, "utf8");
    assert.match(config, /oor:name="OOXMLRecalcMode"[^>]*>\s*<value>0<\/value>/);
    assert.match(config, /oor:name="ODFRecalcMode"[^>]*>\s*<value>0<\/value>/);
  });
});

test("png は壊れたシンボリックリンクも既存の出力として扱い、先頭のページも書かずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    await symlink(join(ws.root, "no-such-target"), join(ws.cwd, "dang-2.png"));

    const result = run(ws, ["png", "book.xlsx", "dang"]);

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(await exists(join(ws.cwd, "dang-1.png")), false, "先頭のページも書かない");
  });
});

test("png は保存の最中に宛先が現れたら、今回作った分を消して何も出さずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    const rival = join(ws.cwd, "race-2.png");
    await installFake(ws.bin, "mkdir", FAKE_MKDIR_RACE);

    const result = run(ws, ["png", "book.xlsx", "race"], { FAKE_RACE_TARGET: rival });

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "", "全枚数が確定するまで出さない");
    assert.equal(await exists(join(ws.cwd, "race-1.png")), false, "先に保存した分を残さない");
    assert.equal(await readFile(rival, "utf8"), "rival", "競合した相手のファイルは変えない");
    assert.deepEqual(await workDirs(ws), []);
  });
});

test("png は親ディレクトリのシンボリックリンクをたどった実体が cwd の外なら、字面が相対でも 2 で拒否する", async () => {
  await withWorkspace(async (ws) => {
    await mkdir(join(ws.root, "outside"));
    await symlink(join(ws.root, "outside"), join(ws.cwd, "link"));
    await mkdir(join(ws.cwd, "real"));
    await symlink(join(ws.cwd, "real"), join(ws.cwd, "alias"));

    const escaped = run(ws, ["png", "book.xlsx", "link/shot"]);
    assert.equal(escaped.status, 2, escaped.stderr);
    assert.deepEqual(await readdir(join(ws.root, "outside")), [], "cwd の外へ書かない");
    assert.equal(await exists(ws.log), false, "変換まで進まない");

    const inside = run(ws, ["png", "book.xlsx", "alias/shot"]);
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(inside.stdout.split("\n")[0], "alias/shot-1.png");
  });
});

test("TERM で終わらない工程も、猶予のあとに強制終了して 1 で終わり、ロックを手放す", async () => {
  await withWorkspace(async (ws) => {
    const started = Date.now();
    const result = run(ws, ["png", "book.xlsx"], {
      FAKE_PDFINFO_MODE: "stubborn",
      U7AGENT_OFFICE_TIMEOUT: "0.3",
      U7AGENT_OFFICE_KILL_AFTER: "0.3",
    });

    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /pdfinfo が期限/);
    assert.ok(Date.now() - started < 3000, "子が自分で終わるのを待たない");
    assert.deepEqual(await workDirs(ws), []);

    const next = run(ws, ["png", "book.xlsx", "after"], { U7AGENT_OFFICE_LOCK_WAIT: "1" });
    assert.equal(next.status, 0, "次の変換が待たされない");
  });
});

test("--self-test は日本語フォントで描けていることを確かめ、工程の失敗と期限切れを 1 で返す", async () => {
  await withWorkspace(async (ws) => {
    const ok = run(ws, ["--self-test"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /self-test ok/);

    const cases: Array<[string, Record<string, string>]> = [
      ["簡体字の字形に落ちた", { FAKE_PDFFONTS_MODE: "nojp" }],
      ["pdftoppm が 7 で失敗", { FAKE_PDFTOPPM_MODE: "code7" }],
      ["pdftoppm の期限切れ", { FAKE_PDFTOPPM_MODE: "sleep", U7AGENT_OFFICE_TIMEOUT: "0.5" }],
    ];
    for (const [label, extra] of cases) {
      const result = run(ws, ["--self-test"], extra);
      assert.equal(result.status, 1, `${label}: ${result.stderr}`);
    }
    assert.deepEqual(await workDirs(ws), []);

    const missing = run(ws, ["--self-test"], {}, await pathWithout(ws, "pdffonts"));
    assert.equal(missing.status, 2, missing.stderr);
  });
});

test("全体のロックを開けないときは、変換を始めずに 2 で終わる", { skip: process.getuid?.() === 0 }, async () => {
  await withWorkspace(async (ws) => {
    const lock = join(ws.tmp, "u7agent-office.lock");
    await writeFile(lock, "");
    await chmod(lock, 0o000);

    const result = run(ws, ["png", "book.xlsx"]);

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /ロックを開けません/);
    assert.equal(await exists(ws.log), false);
  });
});

test(
  "一部だけ消せた古い作業ディレクトリは、マーカーを残し、次の変換の開始時に回収し直す",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      const stale = join(ws.tmp, "u7agent-office.EEEEEE");
      await mkdir(join(stale, "sub"), { recursive: true });
      await writeFile(`${stale}.lock`, await markerFor(stale));
      await writeFile(join(stale, "sub", "left"), "x");
      await chmod(join(stale, "sub"), 0o555);
      try {
        const first = run(ws, ["png", "book.xlsx", "one"]);
        assert.equal(first.status, 0, first.stderr);
        assert.match(first.stderr, /古い作業ディレクトリを消せませんでした/);
        assert.equal(await exists(`${stale}.lock`), true, "マーカーまで消すと、次回の回収の対象から外れる");

        await chmod(join(stale, "sub"), 0o755);
        const second = run(ws, ["png", "book.xlsx", "two"]);
        assert.equal(second.status, 0, second.stderr);
        assert.deepEqual(await workDirs(ws), []);
      } finally {
        await chmod(join(stale, "sub"), 0o755).catch(() => {});
      }
    });
  },
);

/** 出力先に残った、公開前の一時ファイル */
async function strayFiles(ws: Workspace): Promise<string[]> {
  return (await readdir(ws.cwd)).filter((name) => name.startsWith(".u7agent-office."));
}

/** 子が生きているか。回収待ちのゾンビは死んでいるとみなす */
async function isAlive(pid: number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  return stat !== "" && !/^\d+ \(.*\) Z /.test(stat);
}

test("png は保存の途中で別の処理が置き換えたファイルを、巻き戻しで消さない", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);

    const result = run(ws, ["png", "book.xlsx", "race"], {
      FAKE_RIVAL_REPLACE: join(ws.cwd, "race"),
      FAKE_RIVAL_PAGE2: join(ws.cwd, "race-2.png"),
    });

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(
      await readFile(join(ws.cwd, "race-1.png"), "utf8"),
      "rival1",
      "自分が作ったのではないファイルは消さない",
    );
    assert.equal(await readFile(join(ws.cwd, "race-2.png"), "utf8"), "rival2");
  });
});

test(
  "png は巻き戻しで消せなかったファイルを、手で消せるように列挙して失敗する",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);
      try {
        const result = run(ws, ["png", "book.xlsx", "race"], {
          FAKE_RIVAL_PAGE2: join(ws.cwd, "race-2.png"),
          FAKE_RIVAL_LOCKDIR: ws.cwd,
        });

        assert.equal(result.status, 2, result.stderr);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /取り消せなかった、または残っているか確認できなかったファイルがあります/);
        assert.match(result.stderr, /race-1\.png/);
      } finally {
        await chmod(ws.cwd, 0o755);
      }
    });
  },
);

test("png は保存の途中で書き込みに失敗したら、書きかけを含めて今回作った分を消して 1 で終わる", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);

    const result = run(ws, ["png", "book.xlsx", "race"], { FAKE_CAT_FAIL_PAGE2: "1" });

    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /保存できませんでした/);
    assert.equal(await exists(join(ws.cwd, "race-1.png")), false);
    assert.equal(await exists(join(ws.cwd, "race-2.png")), false, "書きかけを残さない");
    assert.deepEqual(await strayFiles(ws), [], "公開前の一時ファイルも残さない");
  });
});

test("png は変換の最中に親ディレクトリがリンクへ差し替わっても、cwd の外にディレクトリを作らない", async () => {
  await withWorkspace(async (ws) => {
    const outside = join(ws.root, "outside");
    await mkdir(outside);

    const result = run(ws, ["png", "book.xlsx", "sub/deep/page"], { FAKE_SWAP_LINK: `sub:${outside}` });

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /cwd の外/);
    assert.deepEqual(await readdir(outside), [], "検査より先に mkdir -p が走ると、外にディレクトリができる");
  });
});

test("直接の子だけが TERM で終わり、孫が TERM を無視する工程も、孫を残さずロックを手放す", async () => {
  await withWorkspace(async (ws) => {
    const pidFile = join(ws.root, "orphan.pid");
    let orphan = 0;
    try {
      const result = run(ws, ["png", "book.xlsx"], {
        FAKE_PDFINFO_MODE: "orphan",
        FAKE_ORPHAN_PID: pidFile,
        U7AGENT_OFFICE_TIMEOUT: "0.3",
        U7AGENT_OFFICE_KILL_AFTER: "0.3",
      });
      orphan = Number((await readFile(pidFile, "utf8")).trim());

      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /pdfinfo が期限/);
      for (let i = 0; i < 20 && (await isAlive(orphan)); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await isAlive(orphan), false, "孫が残ってロックの FD を握り続ける");

      const next = run(ws, ["png", "book.xlsx", "after"], { U7AGENT_OFFICE_LOCK_WAIT: "1" });
      assert.equal(next.status, 0, "次の変換が待たされない");
    } finally {
      if (orphan > 0)
        await Promise.resolve()
          .then(() => process.kill(orphan, "SIGKILL"))
          .catch(() => {});
    }
  });
});

test(
  "作業ディレクトリの親が書き込み不可で rmdir だけ失敗しても、次の変換の開始時に回収する",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      try {
        const first = run(ws, ["png", "book.xlsx", "one"], { FAKE_CHMOD_PARENT: ws.tmp });
        assert.equal(first.status, 0, first.stderr);
        assert.match(first.stderr, /次回の変換で回収します/);
        assert.equal((await workDirs(ws)).length, 2, "rmdir が失敗した領域とマーカーが残る");

        await chmod(ws.tmp, 0o755);
        const second = run(ws, ["png", "book.xlsx", "two"]);
        assert.equal(second.status, 0, second.stderr);
        assert.deepEqual(await workDirs(ws), [], "マーカーが残っているので回収し直せる");
      } finally {
        await chmod(ws.tmp, 0o755);
      }
    });
  },
);

test(
  "recalc は出力先に書けないときの失敗を 1 で返し、既存の出力との衝突の 2 と区別する",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      const readOnly = join(ws.cwd, "ro");
      await mkdir(readOnly);
      await chmod(readOnly, 0o555);
      try {
        const result = run(ws, ["recalc", "book.xlsx", "ro/out.xlsx"]);

        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /保存できませんでした/);
        assert.doesNotMatch(result.stderr, /既に存在します/);
        assert.equal(result.stdout, "");
      } finally {
        await chmod(readOnly, 0o755);
      }
    });
  },
);

test("png の出力は umask どおりの権限で、公開前の一時ファイルを残さない", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["png", "book.xlsx", "mode"]);

    assert.equal(result.status, 0, result.stderr);
    for (const name of result.stdout.trim().split("\n")) {
      const mode = (await stat(join(ws.cwd, name))).mode & 0o777;
      assert.equal(mode, 0o666 & ~process.umask(), `${name} は一時ファイルの 0600 のままにしない`);
    }
    assert.deepEqual(await strayFiles(ws), []);
  });
});

test("png は公開の前に宛先が現れても、相手のファイルを変えず、一時ファイルも残さずに 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);

    const result = run(ws, ["png", "book.xlsx", "race"], { FAKE_RIVAL_ON_PAGE1: join(ws.cwd, "race-1.png") });

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(await readFile(join(ws.cwd, "race-1.png"), "utf8"), "rival1");
    assert.deepEqual(await strayFiles(ws), []);
  });
});

test("png は事前検査のあとに宛先へ FIFO が現れても、塞がらずに今回作った分を消して 2 で終わる", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);

    const result = spawnSync("bash", [ENTRY, "png", "book.xlsx", "race"], {
      cwd: ws.cwd,
      env: envFor(ws, { FAKE_RIVAL_FIFO2: join(ws.cwd, "race-2.png") }),
      encoding: "utf8",
      timeout: 15000,
    });

    assert.equal(result.error, undefined, "FIFO への open が読み手を待って塞がり、全体ロックを離さない");
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(await exists(join(ws.cwd, "race-1.png")), false, "先に保存した分を残さない");
  });
});

test(
  "png は巻き戻しの対象の親を検索できないときも、消せたことにせず列挙して失敗する",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      await installFake(ws.bin, "cat", FAKE_CAT_RIVAL);
      try {
        const result = run(ws, ["png", "book.xlsx", "race"], {
          FAKE_RIVAL_LOCKDIR: ws.cwd,
          FAKE_RIVAL_LOCKMODE: "000",
        });

        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /確認できなかったファイルがあります/);
        assert.match(result.stderr, /race-1\.png/);
      } finally {
        await chmod(ws.cwd, 0o755);
      }
    });
  },
);

test("領域が移動されて同名が別の用途に使われていても、古いマーカーでは消さず、マーカーだけ消す", async () => {
  await withWorkspace(async (ws) => {
    const dir = join(ws.tmp, "u7agent-office.FFFFFF");
    await mkdir(dir);
    await writeFile(`${dir}.lock`, await markerFor(dir));
    await rename(dir, join(ws.root, "moved"));
    await mkdir(dir);
    await writeFile(join(dir, "data"), "別の作業のデータ");

    const result = run(ws, ["png", "book.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(join(dir, "data"), "utf8"), "別の作業のデータ");
    assert.equal(await exists(`${dir}.lock`), false, "何も指していない古いマーカーは残さない");
  });
});

test("マーカーが識別子を持たない領域は、使用中でなくても消さず、警告して残す", async () => {
  await withWorkspace(async (ws) => {
    const dir = join(ws.tmp, "u7agent-office.GGGGGG");
    await mkdir(dir);
    await writeFile(`${dir}.lock`, "");
    await writeFile(join(dir, "note"), "所有を確認できない");

    const result = run(ws, ["png", "book.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /所有を確認できない作業ディレクトリには触りません/);
    assert.equal(await readFile(join(dir, "note"), "utf8"), "所有を確認できない");
    assert.equal(await exists(`${dir}.lock`), true);
  });
});

test("png は 1 枚目を公開したあとに保存先がリンクへ差し替わっても、2 枚目以降を cwd の外へ書かない", async () => {
  await withWorkspace(async (ws) => {
    await installFake(ws.bin, "stat", FAKE_STAT_SWAP);
    const outside = join(ws.root, "outside");
    await mkdir(outside);

    const result = run(ws, ["png", "book.xlsx", "sub/page"], {
      FAKE_STAT_SWAP_DIR: join(ws.cwd, "sub"),
      FAKE_STAT_SWAP_TO: outside,
    });

    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /cwd の外/);
    assert.deepEqual(await readdir(outside), [], "リンクの先 (cwd の外) に何も書かない");
    assert.match(result.stderr, /手で確認してください[\s\S]*sub\/page-1\.png/, "移された先に残った 1 枚目を列挙する");
    assert.equal(await exists(join(ws.cwd, "sub.moved", "page-1.png")), true);
  });
});

test(
  "recalc は公開の直前に親を検索できなくなったら、保存できたことにせず、確認できないパスを知らせて 1 で終わる",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      await installFake(ws.bin, "mv", FAKE_MV);
      const out = join(ws.cwd, "out");
      await mkdir(out);
      try {
        const result = run(ws, ["recalc", "book.xlsx", "out/done.xlsx"], { FAKE_REVOKE_DIR: out });

        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, "", "保存していないのに、保存先を stdout に出さない");
        assert.match(result.stderr, /保存できたか確認できませんでした.*done\.xlsx/);
        assert.match(result.stderr, /一時ファイルを消せたか確認できませんでした.*\.u7agent-office\./);
        await chmod(out, 0o755);
        assert.equal((await readdir(out)).filter((name) => name.startsWith(".u7agent-office.")).length, 1);
      } finally {
        await chmod(out, 0o755);
      }
    });
  },
);

test(
  "recalc は公開先に書けなくなったとき、残った一時ファイルを知らせて 1 で終わる",
  { skip: process.getuid?.() === 0 },
  async () => {
    await withWorkspace(async (ws) => {
      await installFake(ws.bin, "mv", FAKE_MV);
      const out = join(ws.cwd, "out");
      await mkdir(out);
      try {
        const result = run(ws, ["recalc", "book.xlsx", "out/done.xlsx"], {
          FAKE_REVOKE_DIR: out,
          FAKE_REVOKE_MODE: "555",
        });

        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /保存できませんでした: out\/done\.xlsx/);
        assert.match(result.stderr, /一時ファイルを消せたか確認できませんでした/);
      } finally {
        await chmod(out, 0o755);
      }
    });
  },
);

test("変換中に作業ディレクトリが移されて同名の別ディレクトリができても、終了時にその中身を消さない", async () => {
  await withWorkspace(async (ws) => {
    const result = run(ws, ["recalc", "book.xlsx", "out.xlsx"], { FAKE_MOVE_WORK: "1" });

    assert.equal(result.status, 1, "変換結果は移された側にあるので失敗する");
    assert.match(result.stderr, /自分の物と確認できないので消しません/);
    const dirs = (await workDirs(ws)).filter((name) => !name.endsWith(".lock"));
    assert.equal(dirs.length, 1);
    assert.equal(await readFile(join(ws.tmp, dirs[0], "data"), "utf8"), "x", "別のディレクトリの中身は残す");
  });
});

test("png は日本語の名前の入力でも変換でき、既定の出力名は元の名前に従う", async () => {
  await withWorkspace(async (ws) => {
    await writeFile(join(ws.cwd, "勤務表.xlsx"), "original");

    const result = run(ws, ["png", "勤務表.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n"), ["勤務表-1.png", "勤務表-2.png", "勤務表-3.png"]);
    assert.equal(await readFile(join(ws.cwd, "勤務表.xlsx"), "utf8"), "original", "原本は変えない");
  });
});

test("recalc は日本語の名前の入力でも変換でき、既定の出力名は元の名前に従う", async () => {
  await withWorkspace(async (ws) => {
    await writeFile(join(ws.cwd, "勤務表.xlsx"), "original");

    const result = run(ws, ["recalc", "勤務表.xlsx"]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "勤務表.recalc.xlsx");
    assert.equal(await exists(join(ws.cwd, "勤務表.recalc.xlsx")), true);
  });
});

test("拡張子の無い入力と、拡張子に非 ASCII を含む入力も、soffice へは ASCII の名前で渡す", async () => {
  await withWorkspace(async (ws) => {
    await writeFile(join(ws.cwd, "勤務表"), "x");
    await writeFile(join(ws.cwd, "月次.表"), "x");

    for (const name of ["勤務表", "月次.表"]) {
      const result = run(ws, ["png", name, "out"]);
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      await rm(join(ws.cwd, "out-1.png"), { force: true });
      await rm(join(ws.cwd, "out-2.png"), { force: true });
      await rm(join(ws.cwd, "out-3.png"), { force: true });
    }
  });
});
