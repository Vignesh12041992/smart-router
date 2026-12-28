import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { IntelligentRouter, startServer, lastUserText } from "../dist/index.js";

/** Fake OpenRouter: records requests, echoes the model back, streams when asked. */
async function fakeOpenRouter() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      calls.push({ url: req.url, auth: req.headers.authorization, apiKey: req.headers["x-api-key"], beta: req.headers["anthropic-beta"], body });
      if (body.stream) {
        res.setHeader("Content-Type", "text/event-stream");
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: body.model } }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content: "ok" } }] }));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, calls, close: () => new Promise(r => server.close(r)) };
}

const MODELS = { micro: "m/micro", coder: "m/coder", reasoner: "m/reasoner", general: "m/general" };

const CLAUDE = { micro: "c-haiku", coder: "c-sonnet", reasoner: "c-opus", general: "c-sonnet" };

async function setup(apiKey = "sk-or-server", claudeProvider = "openrouter") {
  const upstream = await fakeOpenRouter();
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await router.init();
  const server = await startServer(router, 0, "127.0.0.1", {
    upstreamUrl: upstream.url, apiKey, models: MODELS,
    claudeProvider, anthropicUrl: upstream.url.replace("/api/v1", "/v1"), claudeModels: CLAUDE
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => { await new Promise(r => server.close(r)); await upstream.close(); };
  return { base, upstream, close };
}

const post = (url, body, headers = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("when the client disconnects mid-stream, the upstream request is cancelled", async () => {
  let cancelled;
  const upstreamClosed = new Promise(r => { cancelled = r; });
  const slow = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "text/event-stream");
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\n`);
      res.on("close", () => cancelled(true)); // never ends by itself: only a disconnect can finish it
    });
  });
  await new Promise(r => slow.listen(0, "127.0.0.1", r));
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await router.init();
  const server = await startServer(router, 0, "127.0.0.1", {
    upstreamUrl: `http://127.0.0.1:${slow.address().port}/api/v1`, apiKey: "sk-or-x", models: MODELS, memory: false
  });
  try {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "debug my python function" }] }),
      signal: ctrl.signal
    });
    await res.body.getReader().read(); // the first piece has arrived
    ctrl.abort();                      // the user closes their editor
    const closed = await Promise.race([upstreamClosed, new Promise(r => setTimeout(() => r(false), 2000))]);
    assert.equal(closed, true, "upstream request should have been cancelled");
  } finally {
    server.closeAllConnections();
    slow.closeAllConnections();
    await new Promise(r => server.close(r));
    await new Promise(r => slow.close(r));
  }
});

test("OpenAI endpoint routes by prompt and forwards to OpenRouter", async () => {
  const { base, upstream, close } = await setup();
  try {
    const res = await post(`${base}/v1/chat/completions`, {
      model: "smart-router/auto",
      messages: [{ role: "user", content: "debug my python function" }]
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-smart-router-tier"), "coder");
    assert.equal((await res.json()).model, "m/coder");
    assert.equal(upstream.calls[0].url, "/api/v1/chat/completions");
    assert.equal(upstream.calls[0].auth, "Bearer sk-or-server");
  } finally {
    await close();
  }
});

test("explicit OpenRouter model ids are kept, client keys are forwarded", async () => {
  const { base, upstream, close } = await setup();
  try {
    await post(`${base}/v1/chat/completions`, { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      { Authorization: "Bearer sk-or-client" });
    assert.equal(upstream.calls[0].body.model, "openai/gpt-4o");
    assert.equal(upstream.calls[0].auth, "Bearer sk-or-client");
  } finally {
    await close();
  }
});

test("streaming passes through", async () => {
  const { base, close } = await setup();
  try {
    const res = await post(`${base}/v1/chat/completions`, {
      stream: true,
      messages: [{ role: "user", content: "prove this theorem step by step" }]
    });
    assert.match(res.headers.get("content-type"), /event-stream/);
    const text = await res.text();
    assert.match(text, /m\/reasoner/);
    assert.match(text, /\[DONE\]/);
  } finally {
    await close();
  }
});

test("Claude Code via OpenRouter routes claude-* model names", async () => {
  const { base, upstream, close } = await setup();
  try {
    const res = await post(`${base}/v1/messages`, {
      model: "claude-sonnet-4-5",
      max_tokens: 100,
      messages: [{ role: "user", content: [{ type: "text", text: "write a typescript class" }] }]
    }, { "x-api-key": "sk-or-client", "anthropic-version": "2023-06-01" });
    assert.equal(res.status, 200);
    assert.equal(upstream.calls[0].url, "/api/v1/messages");
    assert.equal(upstream.calls[0].body.model, "m/coder");
    assert.equal(upstream.calls[0].auth, "Bearer sk-or-client");
  } finally {
    await close();
  }
});

test("missing key gives a clear 401", async () => {
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const { base, close } = await setup(null);
  try {
    const res = await post(`${base}/v1/chat/completions`, { messages: [{ role: "user", content: "hi" }] });
    assert.equal(res.status, 401);
    assert.match((await res.json()).error.message, /OPENROUTER_API_KEY/);
  } finally {
    await close();
    if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved;
  }
});

test("/v1/models lists the auto model", async () => {
  const { base, close } = await setup();
  try {
    const { data } = await (await fetch(`${base}/v1/models`)).json();
    assert.equal(data[0].id, "smart-router/auto");
  } finally {
    await close();
  }
});

test("lastUserText skips tool-result turns", () => {
  assert.equal(lastUserText([
    { role: "user", content: [{ type: "text", text: "fix the bug" }] },
    { role: "assistant", content: "..." },
    { role: "user", content: [{ type: "tool_result", content: "ok" }] }
  ]), "fix the bug");
});

test("Claude Code with its own login: only the model changes, auth goes to Anthropic untouched", async () => {
  const { base, upstream, close } = await setup(null, "anthropic");
  try {
    const res = await post(`${base}/v1/messages?beta=true`, {
      model: "claude-sonnet-5-5",
      max_tokens: 100,
      messages: [{ role: "user", content: "prove this theorem step by step" }]
    }, { Authorization: "Bearer user-oauth-token", "anthropic-beta": "oauth-2025-04-20", "anthropic-version": "2023-06-01" });
    assert.equal(res.status, 200);
    assert.equal(upstream.calls[0].url, "/v1/messages?beta=true");
    assert.equal(upstream.calls[0].body.model, "c-opus");
    assert.equal(upstream.calls[0].auth, "Bearer user-oauth-token");
    assert.equal(upstream.calls[0].beta, "oauth-2025-04-20");

    // API-key users work the same way.
    await post(`${base}/v1/messages`, { model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }] },
      { "x-api-key": "sk-ant-user" });
    assert.equal(upstream.calls[1].apiKey, "sk-ant-user");
    assert.equal(upstream.calls[1].body.model, "c-haiku");
  } finally {
    await close();
  }
});

test("Claude Code background Haiku calls and count_tokens", async () => {
  const { base, upstream, close } = await setup(null, "anthropic");
  try {
    await post(`${base}/v1/messages`, { model: "claude-haiku-4-5", messages: [{ role: "user", content: "write a long essay title" }] });
    assert.equal(upstream.calls[0].body.model, "claude-haiku-4-5");

    await post(`${base}/v1/messages/count_tokens`, { model: "claude-sonnet-5-5", messages: [{ role: "user", content: "debug my python function" }] });
    assert.equal(upstream.calls[1].url, "/v1/messages/count_tokens");
    assert.equal(upstream.calls[1].body.model, "c-sonnet");
  } finally {
    await close();
  }
});

test("an Opus-shaped Claude Code request routed to Haiku is adjusted to what Haiku accepts", async () => {
  const { base, upstream, close } = await setup(null, "anthropic");
  try {
    // What Claude Code sends when set to Opus 5.5: 128K output, adaptive thinking, effort.
    const res = await post(`${base}/v1/messages`, {
      model: "claude-opus-5-5", max_tokens: 128000, stream: true,
      thinking: { type: "adaptive" }, output_config: { effort: "xhigh" },
      messages: [{ role: "user", content: "what is 1+1?" }]
    }, { "x-api-key": "sk-ant-user" });
    assert.equal(res.status, 200);
    const sent = upstream.calls[0].body;
    assert.equal(sent.model, "c-haiku");
    assert.equal(sent.max_tokens, 64000);
    assert.equal(sent.thinking, undefined);
    assert.equal(sent.output_config, undefined);

    // Sonnet and Opus take the request as is.
    await post(`${base}/v1/messages`, {
      model: "claude-opus-5-5", max_tokens: 128000, thinking: { type: "adaptive" }, output_config: { effort: "xhigh" },
      messages: [{ role: "user", content: "prove this theorem step by step" }]
    }, { "x-api-key": "sk-ant-user" });
    assert.equal(upstream.calls[1].body.model, "c-opus");
    assert.equal(upstream.calls[1].body.max_tokens, 128000);
    assert.deepEqual(upstream.calls[1].body.output_config, { effort: "xhigh" });

    // A conversation too long for Haiku's 200K window goes to the general model instead.
    await post(`${base}/v1/messages`, {
      model: "claude-opus-5-5", max_tokens: 128000,
      messages: [{ role: "user", content: "x".repeat(700_000) }, { role: "assistant", content: "ok" }, { role: "user", content: "thanks" }]
    }, { "x-api-key": "sk-ant-user" });
    assert.equal(upstream.calls[2].body.model, "c-sonnet");
  } finally {
    await close();
  }
});

test("fitToClaudeModel keeps a valid Haiku thinking budget and turns system messages into user turns", async () => {
  const { fitToClaudeModel } = await import("../dist/index.js");
  const out = fitToClaudeModel({
    max_tokens: 100000, thinking: { type: "enabled", budget_tokens: 90000 },
    messages: [{ role: "user", content: "a" }, { role: "system", content: "be brief" }, { role: "system", content: [] }]
  }, "claude-haiku-4-5");
  assert.equal(out.max_tokens, 64000);
  assert.deepEqual(out.thinking, { type: "enabled", budget_tokens: 63999 });
  assert.deepEqual(out.messages, [{ role: "user", content: "a" }, { role: "user", content: "be brief" }]);
});

test("Claude Code's <system-reminder> context is not routed as part of the prompt", async () => {
  const reminder = "<system-reminder>\nContext: debug the python function, refactor the typescript class, fix the bug, implement the api\n</system-reminder>";
  assert.equal(lastUserText([{ role: "user", content: [{ type: "text", text: reminder }, { type: "text", text: "hey" }] }]), "hey");
  assert.equal(lastUserText([{ role: "user", content: `${reminder}\nwhat is 1+1?` }]), "what is 1+1?");

  const { base, upstream, close } = await setup(null, "anthropic");
  try {
    await post(`${base}/v1/messages`, {
      model: "claude-opus-5-5", max_tokens: 128000,
      messages: [{ role: "user", content: [{ type: "text", text: reminder }, { type: "text", text: "hey" }] }]
    }, { "x-api-key": "sk-ant-user" });
    assert.equal(upstream.calls[0].body.model, "c-haiku");
  } finally {
    await close();
  }
});

test("pasted images and thinking signatures do not make a short chat look too long for Haiku", async () => {
  const { estimateTokens } = await import("../dist/index.js");
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(2_000_000) } };
  const thinking = { type: "thinking", thinking: "", signature: "S".repeat(500_000) };
  const body = { messages: [{ role: "user", content: [image, { type: "text", text: "what is this?" }] }, { role: "assistant", content: [thinking, { type: "text", text: "a chart" }] }, { role: "user", content: "hey" }] };
  assert.ok(estimateTokens(body) < 2000);

  const { base, upstream, close } = await setup(null, "anthropic");
  try {
    await post(`${base}/v1/messages`, { model: "claude-opus-5-5", max_tokens: 128000, ...body }, { "x-api-key": "sk-ant-user" });
    assert.equal(upstream.calls[0].body.model, "c-haiku");
  } finally {
    await close();
  }
});

/** A fake upstream whose answer depends on the model: `plan[model] = {status, headers}`. */
async function setupFailing(plan, extra = {}) {
  const calls = [];
  const upstream = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      calls.push(body.model);
      const p = plan[body.model];
      res.setHeader("Content-Type", "application/json");
      if (p) { for (const [k, v] of Object.entries(p.headers ?? {})) res.setHeader(k, v); res.statusCode = p.status; return res.end(JSON.stringify({ error: { message: "busy" } })); }
      res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content: "ok" } }] }));
    });
  });
  await new Promise(r => upstream.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${upstream.address().port}/api/v1`;
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await router.init();
  const server = await startServer(router, 0, "127.0.0.1", {
    upstreamUrl: url, apiKey: "sk-or-server", models: MODELS, claudeProvider: "anthropic",
    anthropicUrl: url.replace("/api/v1", "/v1"), claudeModels: CLAUDE, ...extra
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => { await new Promise(r => server.close(r)); await new Promise(r => upstream.close(r)); };
  return { base, calls, close };
}

const HARD = "prove this theorem step by step with a rigorous proof";
const KEY = { "x-api-key": "sk-ant-test" };
const claudeMsg = (text, extra = {}) => ({ model: "claude-x", max_tokens: 50, messages: [{ role: "user", content: text }], ...extra });

test("when Opus is overloaded (529), the request is retried on Sonnet", async () => {
  const t = await setupFailing({ "c-opus": { status: 529 } });
  const res = await post(`${t.base}/v1/messages`, claudeMsg(HARD), KEY);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-smart-router-tier"), "general");
  assert.equal(res.headers.get("x-smart-router-model"), "c-sonnet");
  assert.match(res.headers.get("x-smart-router-fallback"), /c-opus -> c-sonnet \(529\)/);
  assert.deepEqual(t.calls, ["c-opus", "c-sonnet"]);
  await t.close();
});

test("an OpenAI-format request falls back from the reasoner to the general model on a 503", async () => {
  const t = await setupFailing({ "m/reasoner": { status: 503 } });
  const res = await post(`${t.base}/v1/chat/completions`, { messages: [{ role: "user", content: HARD }] });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-smart-router-model"), "m/general");
  assert.deepEqual(t.calls, ["m/reasoner", "m/general"]);
  await t.close();
});

test("rate-limit headers from the upstream reach the client, and a 429 with no fallback is passed on", async () => {
  const t = await setupFailing({ "c-sonnet": { status: 429, headers: { "retry-after": "7", "anthropic-ratelimit-requests-remaining": "0", "x-secret": "no" } } });
  const res = await post(`${t.base}/v1/messages`, claudeMsg("hello there, write a short poem"), KEY);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "7");
  assert.equal(res.headers.get("anthropic-ratelimit-requests-remaining"), "0");
  assert.equal(res.headers.get("x-secret"), null);
  assert.equal(t.calls.length, 1);
  await t.close();
});

test("an error that is not a rate limit or server error (400) is not retried", async () => {
  const t = await setupFailing({ "c-opus": { status: 400 } });
  const res = await post(`${t.base}/v1/messages`, claudeMsg(HARD), KEY);
  assert.equal(res.status, 400);
  assert.deepEqual(t.calls, ["c-opus"]);
  await t.close();
});

test("fallback can be switched off", async () => {
  const t = await setupFailing({ "c-opus": { status: 529 } }, { fallback: false });
  const res = await post(`${t.base}/v1/messages`, claudeMsg(HARD), KEY);
  assert.equal(res.status, 529);
  assert.deepEqual(t.calls, ["c-opus"]);
  await t.close();
});

test("X-Smart-Router-Force picks the tier, on both API formats", async () => {
  const t = await setupFailing({});
  let res = await post(`${t.base}/v1/messages`, claudeMsg("hi"), { ...KEY, "X-Smart-Router-Force": "opus" });
  assert.equal(res.headers.get("x-smart-router-model"), "c-opus");
  assert.equal(res.headers.get("x-smart-router-forced"), "reasoner");
  res = await post(`${t.base}/v1/messages`, claudeMsg(HARD), { ...KEY, "X-Smart-Router-Force": "haiku" });
  assert.equal(res.headers.get("x-smart-router-model"), "c-haiku");
  res = await post(`${t.base}/v1/chat/completions`, { messages: [{ role: "user", content: "hi" }] }, { "X-Smart-Router-Force": "reasoner" });
  assert.equal(res.headers.get("x-smart-router-model"), "m/reasoner");
  res = await post(`${t.base}/v1/chat/completions`, { messages: [{ role: "user", content: "hi" }] }, { "X-Smart-Router-Force": "auto" });
  assert.equal(res.headers.get("x-smart-router-forced"), null);
  assert.equal(res.headers.get("x-smart-router-model"), "m/micro");
  await t.close();
});

test("an unknown force value is a 400 that lists the valid ones", async () => {
  const t = await setupFailing({});
  const res = await post(`${t.base}/v1/messages`, claudeMsg("hi"), { ...KEY, "X-Smart-Router-Force": "gpt9" });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /must be one of/);
  assert.equal(t.calls.length, 0);
  await t.close();
});

test("a forced request never falls back", async () => {
  const t = await setupFailing({ "c-opus": { status: 529 } });
  const res = await post(`${t.base}/v1/messages`, claudeMsg("hi"), { ...KEY, "X-Smart-Router-Force": "opus" });
  assert.equal(res.status, 529);
  assert.deepEqual(t.calls, ["c-opus"]);
  await t.close();
});

import os from "node:os";

test("isLocalAddress recognises loopback only", async () => {
  const { isLocalAddress } = await import("../dist/index.js");
  for (const a of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"]) assert.equal(isLocalAddress(a), true, a);
  for (const a of ["192.168.1.5", "10.0.0.2", "::ffff:10.0.0.2", "8.8.8.8", "", undefined]) assert.equal(isLocalAddress(a), false, String(a));
});

test("the server's OpenRouter key is not used for callers from other computers unless sharing is on", async t => {
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === "IPv4" && !i.internal);
  if (!lan) return t.skip("no non-loopback network interface on this machine");
  for (const shareKey of [false, true]) {
    const upstream = await fakeOpenRouter();
    const router = new IntelligentRouter({ engine: "keyword", models: [] });
    await router.init();
    const server = await startServer(router, 0, "0.0.0.0", { upstreamUrl: upstream.url, apiKey: "sk-or-server", models: MODELS, shareKey });
    const port = server.address().port;
    const body = { messages: [{ role: "user", content: "hi" }] };
    const remote = await post(`http://${lan.address}:${port}/v1/chat/completions`, body);
    const local = await post(`http://127.0.0.1:${port}/v1/chat/completions`, body);
    const own = await post(`http://${lan.address}:${port}/v1/chat/completions`, body, { Authorization: "Bearer sk-or-theirs" });
    assert.equal(remote.status, shareKey ? 200 : 401, `remote, shareKey=${shareKey}`);
    assert.equal(local.status, 200, "local caller always works");
    assert.equal(own.status, 200, "a caller's own key always works");
    await new Promise(r => server.close(r));
    await upstream.close();
  }
});

import { usageFromReply, UsageStats } from "../dist/index.js";

test("usageFromReply reads Anthropic JSON, Anthropic streams and OpenAI replies", () => {
  assert.deepEqual(usageFromReply("", '{"content":[],"usage":{"input_tokens":12,"output_tokens":34}}'), { input: 12, output: 34 });
  const head = 'event: message_start\ndata: {"message":{"usage":{"input_tokens":100,"cache_read_input_tokens":50,"output_tokens":1}}}\n';
  const tail = 'event: message_delta\ndata: {"usage":{"output_tokens":7}}\n\nevent: message_stop\n';
  assert.deepEqual(usageFromReply(head, tail), { input: 150, output: 7 });
  assert.deepEqual(usageFromReply("", '{"usage":{"prompt_tokens":5,"completion_tokens":9}}'), { input: 5, output: 9 });
  assert.equal(usageFromReply("data: hello", "data: [DONE]"), undefined);
});

test("UsageStats prices requests and compares them with the baseline model", () => {
  const s = new UsageStats("claude-opus-5-5");
  s.record({ tier: "micro", model: "claude-haiku-4-5", usage: { input: 1000, output: 100 } });
  s.record({ tier: "reasoner", model: "claude-opus-5-5", usage: { input: 1000, output: 100 }, fellBack: true });
  s.record({ tier: "general", model: "some/unknown-model", usage: { input: 10, output: 10 } });
  s.record({ tier: "general", model: "claude-sonnet-5-5" });
  const x = s.snapshot();
  assert.equal(x.requests, 4);
  assert.equal(x.costUsd, 0.0075);
  assert.equal(x.baselineCostUsd, 0.012);
  assert.equal(x.savedUsd, 0.0045);
  assert.equal(x.savedPercent, 37.5);
  assert.equal(x.fallbacks, 1);
  assert.equal(x.requestsWithoutPrice, 1);
  assert.equal(x.requestsWithoutUsage, 1);
  assert.equal(x.byTier.micro.requests, 1);
  s.reset();
  assert.equal(s.snapshot().requests, 0);
});

test("/api/stats counts tokens and cost from real replies, streamed or not, and ignores count_tokens", async () => {
  const upstream = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (req.url.includes("count_tokens")) { res.setHeader("Content-Type", "application/json"); return res.end('{"input_tokens":999}'); }
      if (body.stream) {
        res.setHeader("Content-Type", "text/event-stream");
        res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":1}}}\n\n');
        res.write('event: content_block_delta\ndata: {"delta":{"text":"ok"}}\n\n');
        return res.end('event: message_delta\ndata: {"usage":{"output_tokens":100}}\n\n');
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1000, output_tokens: 100 } }));
    });
  });
  await new Promise(r => upstream.listen(0, "127.0.0.1", r));
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await router.init();
  const real = { micro: "claude-haiku-4-5", general: "claude-sonnet-5-5", coder: "claude-sonnet-5-5", reasoner: "claude-opus-5-5" };
  const server = await startServer(router, 0, "127.0.0.1", {
    claudeProvider: "anthropic", anthropicUrl: `http://127.0.0.1:${upstream.address().port}/v1`, claudeModels: real
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const KEYS = { "x-api-key": "sk-ant-test" };
  await (await post(`${base}/v1/messages`, claudeMsg("hi"), KEYS)).text();
  await (await post(`${base}/v1/messages`, claudeMsg(HARD, { stream: true }), KEYS)).text();
  await (await post(`${base}/v1/messages/count_tokens`, claudeMsg("hi"), KEYS)).text();
  await new Promise(r => setTimeout(r, 50)); // the count is written when the stream ends
  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.equal(stats.requests, 2);
  assert.equal(stats.inputTokens, 2000);
  assert.equal(stats.outputTokens, 200);
  assert.equal(stats.costUsd, 0.0075);
  assert.equal(stats.savedPercent, 37.5);
  assert.equal(stats.byTier.micro.requests, 1);
  assert.equal(stats.byModel["claude-opus-5-5"].requests, 1);
  const reset = await fetch(`${base}/api/stats/reset`, { method: "POST" });
  assert.equal(reset.status, 200);
  assert.equal((await (await fetch(`${base}/api/stats`)).json()).requests, 0);
  await new Promise(r => server.close(r));
  await new Promise(r => upstream.close(r));
});
