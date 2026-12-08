// Transport fault injection: the paths that only exist for when things go wrong —
// CONNECT proxy auth headers, tunnel timeouts, half-dead upstreams, TLS handshakes
// that never complete, socks5 auth negotiation failures, gzip decoding, redirects.
// All fixtures are real sockets: nothing here is a mock of the logic under test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import zlib from "node:zlib";

const { proxyFetch, setActiveSearchProxy } = await import("../packages/core/lib/proxy_fetch.js");

let targetServer, targetPort;
let connectProxy, connectPort;
let blackholeProxy, blackholePort;
let dumbTcp, dumbPort;
let socksAuthServer, socksAuthPort;
let capturedConnectHeaders = null;
const openSockets = new Set();
function track(server) {
  server.on("connection", (s) => { openSockets.add(s); s.on("close", () => openSockets.delete(s)); });
}

before(async () => {
  // target: gzip + deflate + br endpoints, a redirect pair, a hang endpoint
  targetServer = http.createServer((req, res) => {
    if (req.url === "/gzip") {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      return res.end(zlib.gzipSync(JSON.stringify({ compressed: "gzip-ok" })));
    }
    if (req.url === "/deflate") {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "deflate" });
      return res.end(zlib.deflateSync(JSON.stringify({ compressed: "deflate-ok" })));
    }
    if (req.url === "/br") {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "br" });
      return res.end(zlib.brotliCompressSync(JSON.stringify({ compressed: "br-ok" })));
    }
    if (req.url === "/redir") {
      res.writeHead(302, { location: "/final" });
      return res.end();
    }
    if (req.url === "/final") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ arrived: true }));
    }
    if (req.url === "/hang") return; // never respond
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise((r) => targetServer.listen(0, "127.0.0.1", r));
  targetPort = targetServer.address().port;

  // CONNECT proxy that records the request headers before tunneling
  connectProxy = net.createServer((client) => {
    client.once("data", (chunk) => {
      const head = chunk.toString("utf8").split("\r\n\r\n")[0];
      const line = head.split("\r\n")[0];
      capturedConnectHeaders = head;
      const m = /^CONNECT ([^:\s]+):(\d+)/.exec(line);
      if (!m) { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
      const upstream = net.connect(Number(m[2]), m[1], () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on("error", () => client.end());
    });
  });
  await new Promise((r) => connectProxy.listen(0, "127.0.0.1", r));
  connectPort = connectProxy.address().port;

  // black-hole proxy: accepts the socket, never answers the CONNECT
  blackholeProxy = net.createServer(() => {});
  await new Promise((r) => blackholeProxy.listen(0, "127.0.0.1", r));
  blackholePort = blackholeProxy.address().port;

  // dumb TCP endpoint: accepts, never speaks — the TLS-handshake-timeout target
  dumbTcp = net.createServer(() => {});
  await new Promise((r) => dumbTcp.listen(0, "127.0.0.1", r));
  dumbPort = dumbTcp.address().port;

  // socks5 that demands username/password auth, then rejects it
  socksAuthServer = net.createServer((client) => {
    let stage = 0;
    client.on("data", (chunk) => {
      if (stage === 0) {
        client.write(Buffer.from([0x05, 0x02])); // require user/pass auth
        stage = 1;
      } else if (stage === 1) {
        client.write(Buffer.from([0x01, 0x01])); // auth failure
        stage = 2;
      }
    });
  });
  await new Promise((r) => socksAuthServer.listen(0, "127.0.0.1", r));
  socksAuthPort = socksAuthServer.address().port;

  for (const s of [connectProxy, blackholeProxy, dumbTcp, socksAuthServer]) track(s);
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"]) delete process.env[v];
});

after(() => {
  // closeAllConnections for the http target (the /hang connections never close
  // on their own); tracked sockets for the raw net fixtures; then close.
  targetServer?.closeAllConnections?.();
  for (const s of openSockets) { try { s.destroy(); } catch { /* ignore */ } }
  targetServer?.close();
  connectProxy?.close();
  blackholeProxy?.close();
  dumbTcp?.close();
  socksAuthServer?.close();
  setActiveSearchProxy("");
});

test("CONNECT proxy: credentials arrive as a Basic proxy-authorization header", async () => {
  capturedConnectHeaders = null;
  await proxyFetch(`http://127.0.0.1:${targetPort}/authcheck`, {
    proxy: `http://user%40corp:pass%23word@127.0.0.1:${connectPort}`,
  });
  assert.ok(capturedConnectHeaders, "CONNECT reached the proxy");
  const expected = "Basic " + Buffer.from("user@corp:pass#word").toString("base64");
  assert.ok(
    capturedConnectHeaders.toLowerCase().includes(`proxy-authorization: ${expected}`.toLowerCase()),
    `URL-decoded credentials in header. Got:\n${capturedConnectHeaders}`,
  );
});

test("CONNECT tunnel: black-hole proxy surfaces a timeout instead of hanging forever", async () => {
  const start = Date.now();
  await assert.rejects(
    proxyFetch(`http://127.0.0.1:${targetPort}/x`, { proxy: `http://127.0.0.1:${blackholePort}`, timeoutMs: 1500 }),
    /timed out|timeout/i,
  );
  assert.ok(Date.now() - start < 8000, "must not hang past the timeout budget");
});

test("TLS handshake: peer that never speaks TLS fails with handshake timeout", async () => {
  const start = Date.now();
  await assert.rejects(
    proxyFetch(`https://127.0.0.1:${dumbPort}/x`, { proxy: `http://127.0.0.1:${connectPort}`, timeoutMs: 1500 }),
    /TLS handshake|timed out|closed before TLS/i,
  );
  assert.ok(Date.now() - start < 8000);
});

test("socks5: auth rejection surfaces as authentication rejected", async () => {
  await assert.rejects(
    proxyFetch(`http://127.0.0.1:${targetPort}/x`, {
      proxy: `socks5://user:pass@127.0.0.1:${socksAuthPort}`,
      timeoutMs: 4000,
    }),
    /authentication rejected/i,
  );
});

test("response decoding: gzip, deflate and brotli bodies are transparently decompressed", async () => {
  for (const [path, expected] of [["/gzip", "gzip-ok"], ["/deflate", "deflate-ok"], ["/br", "br-ok"]]) {
    const r = await proxyFetch(`http://127.0.0.1:${targetPort}${path}`, { proxy: `http://127.0.0.1:${connectPort}` });
    const data = await r.json();
    assert.equal(data.compressed, expected);
  }
});

test("redirect follow through the tunnel reaches the final location", async () => {
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/redir`, { proxy: `http://127.0.0.1:${connectPort}` });
  const data = await r.json();
  assert.equal(data.arrived, true);
});

test("redirect manual mode returns the 302 with location intact", async () => {
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/redir`, {
    proxy: `http://127.0.0.1:${connectPort}`,
    redirect: "manual",
  });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/final");
});

test("hanging target: overall timeout fires through the tunnel", async () => {
  const start = Date.now();
  await assert.rejects(
    proxyFetch(`http://127.0.0.1:${targetPort}/hang`, { proxy: `http://127.0.0.1:${connectPort}`, timeoutMs: 1500 }),
    /timed out/i,
  );
  assert.ok(Date.now() - start < 8000);
});

test("external abort through the tunnel surfaces as aborted", async () => {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 150);
  await assert.rejects(
    proxyFetch(`http://127.0.0.1:${targetPort}/hang`, { proxy: `http://127.0.0.1:${connectPort}`, timeoutMs: 10000, signal: ctrl.signal }),
    /abort/i,
  );
});

test("mcp adapter: request timeout destroy carries the engine label", async () => {
  const { mcpCall } = await import("../packages/core/lib/mcp_adapter.js");
  await assert.rejects(
    mcpCall(`http://127.0.0.1:${targetPort}/hang`, {}, "tools/call", { name: "x", arguments: {} }, { timeoutMs: 1200, label: "TestEngine" }),
    /TestEngine MCP request timed out after 1200ms/,
  );
});

test("mcp adapter: external abort destroy surfaces as aborted", async () => {
  const { mcpCall } = await import("../packages/core/lib/mcp_adapter.js");
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 150);
  await assert.rejects(
    mcpCall(`http://127.0.0.1:${targetPort}/hang`, {}, "tools/call", { name: "x", arguments: {} }, { timeoutMs: 10000, signal: ctrl.signal, label: "TestEngine" }),
    /TestEngine MCP request aborted/,
  );
});
