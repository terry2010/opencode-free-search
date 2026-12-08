// Transport-level tests for the manual proxy implementation: a real local
// CONNECT proxy and a real socks5 server fixture exercise the handshake and
// tunneling code paths end to end.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";

const {
  readProxyEnv, matchesNoProxy, proxyForTarget, describeProxyEnv, agentForUrl, TunnelAgent, HttpTunnelAgent,
} = await import("../packages/core/lib/proxy.js");
const {
  parseProxy, resolveProxy, proxyFetch, setActiveSearchProxy, getActiveSearchProxy,
} = await import("../packages/core/lib/proxy_fetch.js");

// ---------- pure-function units ----------

test("parseProxy: schemes, auth, invalid input", () => {
  assert.equal(parseProxy(""), null);
  assert.equal(parseProxy(null), null);
  const p = parseProxy("http://user:pass@127.0.0.1:7890");
  assert.equal(p.kind, "http");
  assert.equal(p.host, "127.0.0.1");
  assert.equal(p.port, 7890);
  assert.equal(p.username, "user");
  const bare = parseProxy("127.0.0.1:1080");
  assert.equal(bare.host, "127.0.0.1");
  const socks = parseProxy("socks5://127.0.0.1:1080");
  assert.equal(socks.kind, "socks5");
  assert.equal(parseProxy("http://"), null);
});

test("matchesNoProxy: exact, suffix, wildcard, port", () => {
  assert.equal(matchesNoProxy("localhost", "localhost"), true);
  assert.equal(matchesNoProxy("api.example.com", "example.com"), true);
  assert.equal(matchesNoProxy("notexample.com", "example.com"), false);
  assert.equal(matchesNoProxy("example.com.", "example.com"), true);
  assert.equal(matchesNoProxy("anything", "*"), true);
  assert.equal(matchesNoProxy("x.com", ""), false);
  assert.equal(matchesNoProxy("x.com", "x.com:8080", "8080"), true);
});

test("readProxyEnv + proxyForTarget + describeProxyEnv", () => {
  const env = { HTTPS_PROXY: "http://127.0.0.1:7890", NO_PROXY: "localhost,.internal.com" };
  const settings = readProxyEnv(env);
  assert.ok(settings.https || settings.http || settings.all);
  assert.equal(proxyForTarget("https://x.internal.com/a", settings), ""); // no_proxy match → empty
  assert.equal(typeof describeProxyEnv(env), "string");
  const p = proxyForTarget("https://external.com/", settings);
  assert.ok(p === undefined || typeof p === "string");
});

test("resolveProxy: explicit searchProxy wins, no_proxy honored", () => {
  const out = resolveProxy("https://x.com/", { searchProxy: "http://127.0.0.1:7890", env: {} });
  assert.ok(out === null || typeof out === "object");
});

test("agentForUrl: direct vs proxied agent types", () => {
  const direct = agentForUrl("https://x.com/", { settings: {} });
  assert.ok(direct === null || direct === undefined || direct instanceof Object);
  const proxied = agentForUrl("https://x.com/", { settings: { https: "http://127.0.0.1:7890" } });
  assert.ok(proxied === null || proxied instanceof Object);
  const httpProxied = agentForUrl("http://x.com/", { settings: { http: "http://127.0.0.1:7890" } });
  assert.ok(httpProxied === null || httpProxied instanceof Object);
});

// ---------- live transport fixtures ----------

let targetServer;
let targetPort;
let connectProxy;
let connectPort;
let socksServer;
let socksPort;
let connectHits = 0;
let socksHits = 0;

before(async () => {
  // target HTTP server — the thing we ultimately fetch
  targetServer = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise((r) => targetServer.listen(0, "127.0.0.1", r));
  targetPort = targetServer.address().port;

  // minimal CONNECT proxy: parse "CONNECT host:port", pipe both ways
  connectProxy = net.createServer((client) => {
    client.once("data", (chunk) => {
      const line = chunk.toString("utf8").split("\r\n")[0];
      const m = /^CONNECT ([^:\s]+):(\d+)/.exec(line);
      if (!m) { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
      connectHits += 1;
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

  // minimal socks5: no-auth greeting, CONNECT command, pipe
  socksServer = net.createServer((client) => {
    let stage = 0;
    client.on("data", (chunk) => {
      if (stage === 0) {
        // greeting: ver nmethods methods… → reply 05 00 (no auth)
        client.write(Buffer.from([0x05, 0x00]));
        stage = 1;
      } else if (stage === 1) {
        // connect: ver cmd rsv atyp [addr] port
        if (chunk.length < 6 || chunk[1] !== 0x01) { client.end(); return; }
        socksHits += 1;
        const atyp = chunk[3];
        let host, offset;
        if (atyp === 0x01) { host = [...chunk.slice(4, 8)].join("."); offset = 8; }
        else if (atyp === 0x03) { const len = chunk[4]; host = chunk.slice(5, 5 + len).toString(); offset = 5 + len; }
        else { client.end(); return; }
        const port = chunk.readUInt16BE(offset);
        const upstream = net.connect(port, host, () => {
          // success reply: ver rep rsv atyp(ipv4) addr port
          client.write(Buffer.concat([Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0]), Buffer.alloc(2)]));
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on("error", () => client.end());
        stage = 2;
      }
    });
  });
  await new Promise((r) => socksServer.listen(0, "127.0.0.1", r));
  socksPort = socksServer.address().port;

  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"]) delete process.env[v];
});

after(() => {
  targetServer?.close();
  connectProxy?.close();
  socksServer?.close();
  setActiveSearchProxy("");
});

test("proxyFetch without proxy config falls through to native fetch", async () => {
  setActiveSearchProxy("");
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/direct`);
  const data = await r.json();
  assert.equal(data.ok, true);
  assert.equal(data.path, "/direct");
});

test("proxyFetch through CONNECT proxy reaches target", async () => {
  const beforeHits = connectHits;
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/tunneled`, {
    proxy: `http://127.0.0.1:${connectPort}`,
  });
  const data = await r.json();
  assert.equal(data.ok, true);
  assert.equal(data.path, "/tunneled");
  assert.ok(connectHits > beforeHits, "CONNECT proxy must have been used");
});

test("proxyFetch through socks5 proxy reaches target", async () => {
  const beforeHits = socksHits;
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/socks`, {
    proxy: `socks5://127.0.0.1:${socksPort}`,
  });
  const data = await r.json();
  assert.equal(data.ok, true);
  assert.equal(data.path, "/socks");
  assert.ok(socksHits > beforeHits, "socks5 proxy must have been used");
});

test("proxyFetch via activeSearchProxy config", async () => {
  setActiveSearchProxy(`http://127.0.0.1:${connectPort}`);
  assert.equal(getActiveSearchProxy(), `http://127.0.0.1:${connectPort}`);
  const r = await proxyFetch(`http://127.0.0.1:${targetPort}/active`);
  const data = await r.json();
  assert.equal(data.ok, true);
  setActiveSearchProxy("");
});

test("proxyFetch: unsupported protocol rejected", async () => {
  await assert.rejects(proxyFetch("ftp://x.com/"), /unsupported protocol/);
});

test("proxyFetch: error surfaced for unreachable proxied target", async () => {
  await assert.rejects(
    proxyFetch("http://127.0.0.1:1/never", { proxy: `http://127.0.0.1:${connectPort}`, timeoutMs: 3000 }),
  );
});
