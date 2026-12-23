import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { IntelligentRouter, startServer } from "../dist/index.js";
import { fakeOllama } from "./helpers.js";

test("dashboard API routes and streams answers", async () => {
  const ollama = await fakeOllama();
  const router = new IntelligentRouter({ engine: "keyword", ollamaUrl: ollama.url });
  await router.init();
  const server = await startServer(router, 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Smart Router/);
    assert.doesNotMatch(html, /EverOS|Floci/i);

    const status = await (await fetch(base + "/api/status")).json();
    assert.equal(status.ollamaOnline, true);

    const route = await fetch(base + "/api/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "debug my rust code" })
    });
    const decision = await route.json();
    assert.equal(decision.modelName, "qwen2.5-coder:7b");

    const bad = await fetch(base + "/api/route", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(bad.status, 400);

    const stream = await (await fetch(`${base}/api/stream?model=phi:latest&prompt=hi`)).text();
    assert.match(stream, /"token":"Hello "/);
    assert.match(stream, /"token":"phi:latest"/);
    assert.match(stream, /data: \[DONE\]/);
  } finally {
    await new Promise(r => server.close(r));
    await ollama.close();
  }
});

test("dashboard stream stops Ollama when the tab closes", async () => {
  let cancelled;
  const ollamaClosed = new Promise(r => { cancelled = r; });
  const slow = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/x-ndjson");
      res.write(JSON.stringify({ response: "Hello " }) + "\n");
      res.on("close", () => cancelled(true)); // keeps "generating" until the connection drops
    });
  });
  await new Promise(r => slow.listen(0, "127.0.0.1", r));
  const router = new IntelligentRouter({ engine: "keyword", ollamaUrl: `http://127.0.0.1:${slow.address().port}`, models: [] });
  await router.init();
  const server = await startServer(router, 0);
  try {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/stream?model=phi:latest&prompt=hi`, { signal: ctrl.signal });
    await res.body.getReader().read();
    ctrl.abort();
    const closed = await Promise.race([ollamaClosed, new Promise(r => setTimeout(() => r(false), 2000))]);
    assert.equal(closed, true, "Ollama request should have been cancelled");
  } finally {
    server.closeAllConnections();
    slow.closeAllConnections();
    await new Promise(r => server.close(r));
    await new Promise(r => slow.close(r));
  }
});

test("stream reports an error when Ollama is down", async () => {
  const router = new IntelligentRouter({ engine: "keyword", ollamaUrl: "http://127.0.0.1:1" });
  await router.init();
  const server = await startServer(router, 0);
  try {
    const text = await (await fetch(`http://127.0.0.1:${server.address().port}/api/stream?model=x&prompt=hi`)).text();
    assert.match(text, /Could not reach Ollama/);
    assert.match(text, /\[DONE\]/);
  } finally {
    await new Promise(r => server.close(r));
  }
});
