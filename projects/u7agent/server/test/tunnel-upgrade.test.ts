import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createConnection, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import test, { type TestContext } from "node:test";
import { setImmediate as flush, setTimeout as delay } from "node:timers/promises";
import type { CloudflaredExit, CloudflaredLauncher } from "../src/cloudflared";
import type { RuntimeServeStatus } from "../src/schema";
import { SERVE_STATUS_CACHE_MS } from "../src/serve";
import { createServiceProxy } from "../src/service-proxy";
import { ServeTunnelService, type TunnelDnsLookup } from "../src/service-tunnel";
import { createTunnelGate, TUNNEL_GATE_GRACE_MS } from "../src/tunnel-gate";
import type { TunnelTimers } from "../src/tunnel-timers";

const HOST = "127.0.0.1";
const TEST_TIMEOUT = { timeout: 8_000 };
const SHARE_URL = "https://share.example.test";
const TTL_MS = 15 * 60_000;
const STATUS: RuntimeServeStatus = {
  reachable: true,
  generation: "gen-1",
  owner: { sessionId: "app", title: "アプリ" },
  command: { cwd: "projects/app", command: "pnpm dev" },
};
const REPLACED: RuntimeServeStatus = {
  ...STATUS,
  generation: "gen-2",
  owner: { sessionId: "other", title: "別アプリ" },
};
const WAITING: RuntimeServeStatus = { ...STATUS, generation: "gen-2", owner: null };
const UNREACHABLE: RuntimeServeStatus = { reachable: false, generation: null, owner: null, command: null };

const REQUEST = [
  "GET /socket HTTP/1.1",
  "Host: share.example.test",
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "",
  "",
].join("\r\n");
const SWITCHING = [
  "HTTP/1.1 101 Switching Protocols",
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
  "",
  "",
].join("\r\n");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeClock() {
  let now = 1_000;
  let id = 0;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const timers: TunnelTimers = {
    setTimeout(callback, ms) {
      pending.set(++id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle as number);
    },
  };
  return {
    timers,
    now: () => now,
    pending: () => pending.size,
    elapse(ms: number) {
      now += ms;
    },
    async advance(ms: number) {
      now += ms;
      for (const [id, entry] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
        if (entry.at <= now && pending.delete(id)) entry.callback();
      }
      await flush();
    },
  };
}

function waitClosed(socket: Duplex) {
  return new Promise<void>((resolve) => socket.once("close", resolve));
}

function connect(t: TestContext, port: number) {
  const socket = createConnection(port, HOST);
  t.after(() => socket.destroy());
  const closed = waitClosed(socket);
  const handshake = deferred<string>();
  let received = "";
  socket.setEncoding("utf8");
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk: string) => {
    received += chunk;
    if (received.includes("\r\n\r\n")) handshake.resolve(received.split("\r\n", 1)[0]);
  });
  void closed.then(() => handshake.resolve(received));
  socket.write(REQUEST);
  return { socket, closed, handshake: handshake.promise, received: () => received };
}

async function until(condition: () => boolean) {
  for (let tries = 0; tries < 100; tries++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail("観測した変化が期限までに現れませんでした");
}

async function setup(t: TestContext, options: { dns?: TunnelDnsLookup; handshakeTimeoutMs?: number } = {}) {
  const sockets = new Set<Socket>();
  const peers: { socket: Duplex; closed: Promise<void> }[] = [];
  let autoSwitch = true;
  let answerHttp = true;
  const upstream = createServer((_req, res) => {
    if (answerHttp) res.end("upstream");
    else res.destroy();
  });
  upstream.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
  });
  upstream.on("upgrade", (_req, socket) => {
    socket.allowHalfOpen = false;
    peers.push({ socket, closed: waitClosed(socket) });
    if (autoSwitch) socket.write(SWITCHING);
    socket.pipe(socket);
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });
  await once(upstream.listen(0, HOST), "listening");
  const address = upstream.address();
  assert.ok(address !== null && typeof address !== "string");

  const clock = fakeClock();
  const launched = deferred<number>();
  const exited = deferred<CloudflaredExit>();
  const launcher: CloudflaredLauncher = {
    availability: () => ({ available: true, binary: "/cloudflared", stateDir: "/store/tunnel" }),
    launch({ originPort }) {
      launched.resolve(originPort);
      return { ready: Promise.resolve({ url: SHARE_URL }), exited: exited.promise, stop: async () => {} };
    },
    sweepOrphans: async () => ({ killed: 0, failed: 0, removedRecords: 0, removedHomes: 0 }),
  };
  let runtimeStatus = async () => STATUS;
  let probes = 0;
  const service = new ServeTunnelService({
    launcher,
    sandboxConfigured: true,
    sandboxHost: HOST,
    serve: {
      runtimeStatus: () => {
        probes++;
        return runtimeStatus();
      },
    },
    dns: options.dns ?? (async () => true),
    sleep: async () => {},
    timers: clock.timers,
    now: clock.now,
    createGate: (gate) =>
      createTunnelGate({
        ...gate,
        proxy: createServiceProxy({ host: HOST, port: address.port }),
        webSocketUpstream: {
          ...gate.webSocketUpstream,
          port: address.port,
          handshakeTimeoutMs: options.handshakeTimeoutMs,
        },
      }),
  });
  t.after(() => service.shutdown());
  assert.ok(STATUS.generation);
  const starting = service.start({ generation: STATUS.generation, ttlMinutes: 15 });
  const port = await launched.promise;
  if (!options.dns) await starting;
  return {
    clock,
    peers,
    service,
    starting,
    connect: () => connect(t, port),
    http: () => fetch(`http://${HOST}:${port}/`),
    calls: () => probes,
    hold101: () => {
      autoSwitch = false;
    },
    dropHttp: () => {
      answerHttp = false;
    },
    exit: () => exited.resolve({ code: 1, signal: null, stderrTail: "" }),
    status(next: RuntimeServeStatus | Error) {
      runtimeStatus = async () => {
        if (next instanceof Error) throw next;
        return next;
      };
    },
    holdStatus() {
      const started = deferred<void>();
      const result = deferred<RuntimeServeStatus>();
      runtimeStatus = () => {
        started.resolve();
        return result.promise;
      };
      return { started: started.promise, resolve: result.resolve };
    },
  };
}

test("準備中は WS を通さず HTTP は転送し、共有中は起動元不明でも同一世代なら双方向に通す", TEST_TIMEOUT, async (t) => {
  const dns = deferred<boolean>();
  const f = await setup(t, { dns: () => dns.promise });
  const early = f.connect();
  await early.closed;
  assert.equal(early.received(), "");
  assert.equal(f.peers.length, 0);
  assert.equal(await (await f.http()).text(), "upstream");
  dns.resolve(true);
  assert.equal((await f.starting).state, "active");

  f.status({ ...STATUS, owner: null });
  const client = f.connect();
  assert.match(await client.handshake, /^HTTP\/1.1 101 /);
  f.peers[0].socket.write("from app");
  await until(() => client.received().endsWith("from app"));
  client.socket.write("from client");
  await until(() => client.received().endsWith("from appfrom client"));
});

for (const [label, status] of [
  ["到達不可", UNREACHABLE],
  ["状態の照会失敗", new Error("sandbox down")],
  ["同一性の確認待ち", WAITING],
  ["別アプリへの置き換え", REPLACED],
] as const) {
  test(`${label}では新規 WS を上流へ渡さず、既存と 101 待ちの接続も閉じる`, TEST_TIMEOUT, async (t) => {
    const f = await setup(t);
    const established = f.connect();
    assert.match(await established.handshake, /^HTTP\/1.1 101 /);
    f.hold101();
    const handshaking = f.connect();
    await until(() => f.peers.length === 2);
    f.status(status);

    const refused = f.connect();
    await Promise.all([established.closed, handshaking.closed, refused.closed, ...f.peers.map((peer) => peer.closed)]);
    assert.equal(refused.received(), "");
    assert.equal(handshaking.received(), "");
    assert.equal(f.peers.length, 2);
    if (status === REPLACED) {
      await f.service.shutdown();
      assert.equal(f.service.status().lastEnded?.reason, "replaced");
      return;
    }

    assert.equal(f.service.status().active?.url, SHARE_URL);
    if (status === UNREACHABLE) {
      f.dropHttp();
      assert.equal((await f.http()).status, 502);
    }
    f.status(STATUS);
    const recovered = f.connect();
    await until(() => f.peers.length === 3);
    f.peers[2].socket.write(SWITCHING);
    assert.match(await recovered.handshake, /^HTTP\/1.1 101 /);
    assert.equal(f.service.status().active?.url, SHARE_URL);
  });
}

test("HTTP が先に同じ対象へ再束縛したら旧世代を切り、同じゲートで新世代に接続できる", TEST_TIMEOUT, async (t) => {
  const f = await setup(t);
  const established = f.connect();
  assert.match(await established.handshake, /^HTTP\/1.1 101 /);
  f.hold101();
  const handshaking = f.connect();
  await until(() => f.peers.length === 2);
  f.status({ ...STATUS, generation: "gen-2" });
  assert.equal(await (await f.http()).text(), "upstream");
  f.peers[1].socket.write(SWITCHING);
  await Promise.all([established.closed, handshaking.closed, f.peers[1].closed]);
  assert.equal(handshaking.received(), "");

  const rebound = f.connect();
  await until(() => f.peers.length === 3);
  f.peers[2].socket.write(SWITCHING);
  assert.match(await rebound.handshake, /^HTTP\/1.1 101 /);
  assert.equal(f.service.status().active?.url, SHARE_URL);
});

for (const termination of ["クライアントの FIN", "クライアントの RST", "状態照会のタイムアウト", "共有停止"] as const) {
  test(`状態照会中に${termination}が起きたら、遅れて確認できても転送しない`, TEST_TIMEOUT, async (t) => {
    const f = await setup(t);
    const lookup = f.holdStatus();
    const client = f.connect();
    await lookup.started;
    if (termination === "クライアントの FIN") client.socket.end();
    if (termination === "クライアントの RST") client.socket.resetAndDestroy();
    if (termination === "状態照会のタイムアウト") await f.clock.advance(TTL_MS / 2);
    if (termination === "共有停止") await f.service.stop();
    await client.closed;
    await until(() => f.clock.pending() === (termination === "共有停止" ? 0 : 1));
    lookup.resolve(STATUS);
    await flush();
    assert.equal(f.peers.length, 0);
  });
}

test("期限タイマーが遅れても、照会と上流 101 の完了で期限外の WS を確立しない", TEST_TIMEOUT, async (t) => {
  const f = await setup(t);
  f.hold101();
  const handshaking = f.connect();
  await until(() => f.peers.length === 1);
  const lookup = f.holdStatus();
  const authorizing = f.connect();
  await lookup.started;
  f.clock.elapse(TTL_MS);
  lookup.resolve(STATUS);
  f.peers[0].socket.write(SWITCHING);
  await Promise.all([authorizing.closed, handshaking.closed, f.peers[0].closed]);
  assert.equal(handshaking.received(), "");
  assert.equal(f.peers.length, 1);
  const expired = f.connect();
  await expired.closed;
  assert.equal(expired.received(), "");
  assert.equal(f.peers.length, 1);
  assert.equal((await f.http()).status, 410);
});

for (const reason of ["stopped", "expired", "exited"] as const) {
  test(`共有終了（${reason}）は確立済みと 101 待ちを両方閉じる`, TEST_TIMEOUT, async (t) => {
    const f = await setup(t);
    const established = f.connect();
    assert.match(await established.handshake, /^HTTP\/1.1 101 /);
    f.hold101();
    const handshaking = f.connect();
    await until(() => f.peers.length === 2);

    if (reason === "stopped") await f.service.shutdown();
    if (reason === "expired") await f.clock.advance(TTL_MS);
    if (reason === "exited") f.exit();
    await Promise.all([established.closed, handshaking.closed, ...f.peers.map((peer) => peer.closed)]);
    await f.service.shutdown();
    assert.equal(handshaking.received(), "");
    assert.equal(f.service.status().lastEnded?.reason, reason);
    assert.equal(f.clock.pending(), 0);
  });
}

test("接続だけで置き換えを検知し、確認待ちの猶予は最後の切断後も満了する", TEST_TIMEOUT, async (t) => {
  const f = await setup(t);
  const client = f.connect();
  assert.match(await client.handshake, /^HTTP\/1.1 101 /);
  f.status(WAITING);
  await f.clock.advance(SERVE_STATUS_CACHE_MS);
  await client.closed;
  assert.equal(f.service.status().active?.url, SHARE_URL);
  assert.equal(f.clock.pending(), 2); // 共有期限と確認待ちの猶予
  f.status(REPLACED);
  await f.clock.advance(TUNNEL_GATE_GRACE_MS);
  await f.service.shutdown();
  assert.equal(f.service.status().lastEnded?.reason, "replaced");
});

test(
  "複数の WS と遅い照会でも確認は重ならず、新規 HTTP がなくても置き換えで共有を終了する",
  TEST_TIMEOUT,
  async (t) => {
    const f = await setup(t);
    const clients = [f.connect(), f.connect()];
    for (const client of clients) assert.match(await client.handshake, /^HTTP\/1.1 101 /);
    const before = f.calls();
    const lookup = f.holdStatus();
    await f.clock.advance(SERVE_STATUS_CACHE_MS);
    await lookup.started;
    clients.push(f.connect());
    await until(() => f.clock.pending() === 2); // 共有期限と新しい接続の判定待ち
    await f.clock.advance(SERVE_STATUS_CACHE_MS * 2);
    assert.equal(f.calls(), before + 1);
    lookup.resolve(REPLACED);
    await Promise.all(clients.map((client) => client.closed));
    await f.service.shutdown();
    assert.equal(f.service.status().lastEnded?.reason, "replaced");
  },
);

for (const end of ["切断", "拒否", "タイムアウト"] as const) {
  test(`最後の WS が${end}でなくなったら監視を止める`, TEST_TIMEOUT, async (t) => {
    const f = await setup(t, { handshakeTimeoutMs: end === "タイムアウト" ? 250 : 5_000 });
    if (end !== "切断") f.hold101();
    const client = f.connect();
    await until(() => f.peers.length === 1);
    if (end === "拒否") f.peers[0].socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    if (end === "切断") {
      assert.match(await client.handshake, /^HTTP\/1.1 101 /);
      client.socket.end();
    }
    await client.closed;
    await until(() => f.clock.pending() === 1);
    const before = f.calls();
    await f.clock.advance(SERVE_STATUS_CACHE_MS * 2);
    assert.equal(f.calls(), before);
    assert.equal(f.service.status().state, "active");
  });
}
