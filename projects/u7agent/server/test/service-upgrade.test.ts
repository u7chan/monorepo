import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, Server } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import test, { type TestContext } from "node:test";
import { createAdaptorServer } from "@hono/node-server";
import { createServiceProxy, createUpgradeForwarder } from "../src/service-proxy";

const HOST = "127.0.0.1";
const TEST_TIMEOUT = { timeout: 5_000 };
type Timeouts = Pick<NonNullable<Parameters<typeof createUpgradeForwarder>[0]>, "handshakeTimeoutMs" | "idleTimeoutMs">;
const REQUEST = [
  "GET /socket?channel=demo%2Froom HTTP/1.1",
  "Host: service.example.test",
  "Connection: Upgrade, X-Hop",
  "Upgrade: websocket",
  "Origin: https://page.example.test",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Protocol: sample",
  "Sec-WebSocket-Extensions: permessage-deflate",
  'If-None-Match: "example"',
  "X-Hop: client",
  "",
  "",
].join("\r\n");
const RESPONSE = [
  "HTTP/1.1 101 Switching Protocols",
  "Connection: Upgrade, X-Hop",
  "Upgrade: websocket",
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
  "Sec-WebSocket-Protocol: sample",
  "Sec-WebSocket-Extensions: permessage-deflate",
  "Cache-Control: private",
  "X-Hop: upstream",
  "",
  "",
].join("\r\n");

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function listen(t: TestContext, server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return closeServer(server);
  });
  await once(server.listen(0, HOST), "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

async function startProxy(t: TestContext, port: number, timeouts: Timeouts = {}) {
  const options = { host: HOST, port, ...timeouts };
  const forwarder = createUpgradeForwarder(options);
  const server = createAdaptorServer({ fetch: createServiceProxy(options).fetch });
  assert.ok(server instanceof Server);
  server.on("upgrade", forwarder.forward);
  t.after(forwarder.close);
  return { forwarder, server, port: await listen(t, server) };
}

async function connect(t: TestContext, port: number): Promise<Socket> {
  const socket = createConnection(port, HOST);
  socket.on("error", () => socket.destroy());
  t.after(() => socket.destroy());
  await once(socket, "connect");
  return socket;
}

async function readUntil(socket: Socket, complete: (bytes: Buffer) => boolean): Promise<Buffer> {
  let bytes = Buffer.alloc(0);
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    bytes = Buffer.concat([bytes, chunk]);
    if (complete(bytes)) return bytes;
  }
  assert.fail("読み取りが終わる前にソケットが閉じました");
}

async function readUpgrade(socket: Socket, payloadSize = 0) {
  const bytes = await readUntil(socket, (data) => {
    const end = data.indexOf("\r\n\r\n");
    return end >= 0 && data.length >= end + 4 + payloadSize;
  });
  const end = bytes.indexOf("\r\n\r\n");
  const [status, ...headers] = bytes.subarray(0, end).toString("latin1").split("\r\n");
  assert.match(status, /^HTTP\/1\.1 101 /);
  return {
    headers: headers.map((header) => header.replace(/^[^:]+/, (name) => name.toLowerCase())),
    payload: bytes.subarray(end + 4),
  };
}

async function readToClose(socket: Socket): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk);
  return Buffer.concat(chunks).toString("latin1");
}

async function openPair(t: TestContext, timeouts: Timeouts = {}) {
  const upstream = createServer();
  const peerPromise = new Promise<Duplex>((resolve) => {
    upstream.once("upgrade", (_req, peer) => {
      peer.allowHalfOpen = false;
      peer.write(RESPONSE);
      peer.resume();
      resolve(peer);
    });
  });
  const proxy = await startProxy(t, await listen(t, upstream), timeouts);
  const client = await connect(t, proxy.port);
  client.write(REQUEST);
  const peer = await peerPromise;
  await readUpgrade(client);
  return { client, peer, ...proxy };
}

test("ハンドシェイクのヘッダと両側の先行バイトを転送し、101 の後も双方向に流す", TEST_TIMEOUT, async (t) => {
  const clientHead = Buffer.from([0x00, 0xff, 0x80]);
  const upstreamHead = Buffer.from([0x01, 0xfe]);
  let seen: { url?: string; headers: IncomingHttpHeaders } | undefined;
  const upstream = createServer();
  upstream.on("upgrade", (req, socket, head) => {
    seen = { url: req.url, headers: req.headers };
    socket.write(Buffer.concat([Buffer.from(RESPONSE), upstreamHead, head]));
    socket.pipe(socket);
  });

  const upstreamPort = await listen(t, upstream);
  const { port } = await startProxy(t, upstreamPort);
  const client = await connect(t, port);
  client.write(Buffer.concat([Buffer.from(REQUEST), clientHead]));
  const { headers, payload } = await readUpgrade(client, upstreamHead.length + clientHead.length);
  assert.deepEqual(payload, Buffer.concat([upstreamHead, clientHead]));
  assert.ok(headers.includes("sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));
  assert.ok(headers.includes("sec-websocket-protocol: sample"));
  assert.ok(headers.includes("sec-websocket-extensions: permessage-deflate"));
  assert.ok(headers.includes("cache-control: private"));
  assert.ok(!headers.some((header) => header.startsWith("x-hop:")));
  assert.equal(seen?.url, "/socket?channel=demo%2Froom");
  assert.deepEqual(seen?.headers, {
    host: `${HOST}:${upstreamPort}`,
    connection: "Upgrade",
    upgrade: "websocket",
    origin: "https://page.example.test",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    "sec-websocket-version": "13",
    "sec-websocket-protocol": "sample",
    "sec-websocket-extensions": "permessage-deflate",
    "if-none-match": '"example"',
  });

  const message = Buffer.from([0x02, 0xfd, 0x7f]);
  client.write(message);
  assert.deepEqual(await readUntil(client, (data) => data.length >= message.length), message);
});

test("上流が停止しているときは 502 を返して閉じる", TEST_TIMEOUT, async (t) => {
  const stopped = createServer();
  const upstreamPort = await listen(t, stopped);
  await closeServer(stopped);
  const { port } = await startProxy(t, upstreamPort);
  const client = await connect(t, port);
  client.write(REQUEST);
  assert.match(await readToClose(client), /^HTTP\/1\.1 502 /);
});

test("上流がハンドシェイクを拒否したらステータスを返して閉じる", TEST_TIMEOUT, async (t) => {
  const upstream = createServer();
  upstream.on("upgrade", (_req, socket) => {
    socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\n\r\n");
  });
  const { port } = await startProxy(t, await listen(t, upstream));
  const client = await connect(t, port);
  client.write(REQUEST);
  assert.match(await readToClose(client), /^HTTP\/1\.1 403 /);
});

test("101 が来なければタイムアウトで 502 を返し、上流接続も閉じる", TEST_TIMEOUT, async (t) => {
  const upstream = createServer();
  const upstreamClosed = new Promise((resolve) => {
    upstream.on("upgrade", (_req, socket) => {
      socket.allowHalfOpen = false;
      socket.once("close", resolve);
      socket.resume();
    });
  });
  const { port } = await startProxy(t, await listen(t, upstream), { handshakeTimeoutMs: 200 });
  const client = await connect(t, port);
  client.write(REQUEST);
  assert.match(await readToClose(client), /^HTTP\/1\.1 502 /);
  await upstreamClosed;
});

test("クライアントが切断すると上流も閉じる", TEST_TIMEOUT, async (t) => {
  const { peer, client } = await openPair(t);
  const closed = once(peer, "close");
  client.destroy();
  await closed;
});

test("上流が送信直後に閉じても、末尾のバイトを届けてからクライアントを閉じる", TEST_TIMEOUT, async (t) => {
  const { peer, client } = await openPair(t);
  const received = readToClose(client);
  peer.end("last bytes");
  assert.equal(await received, "last bytes");
});

test("通信が途絶えたら upgrade 済みの両側を閉じる", TEST_TIMEOUT, async (t) => {
  const { client, peer } = await openPair(t, { idleTimeoutMs: 200 });
  client.resume();
  await Promise.all([once(client, "close"), once(peer, "close")]);
});

test("HTTP の closeAllConnections では切れず、forwarder を閉じると両側が切れる", TEST_TIMEOUT, async (t) => {
  const { client, peer, server, forwarder } = await openPair(t);
  server.closeAllConnections();
  peer.write("still connected");
  assert.equal((await readUntil(client, (data) => data.length >= 15)).toString(), "still connected");

  const closed = Promise.all([once(client, "close"), once(peer, "close")]);
  client.resume();
  forwarder.close();
  await closed;
});
