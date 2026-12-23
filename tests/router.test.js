import { test } from "node:test";
import assert from "node:assert/strict";
import { IntelligentRouter, classifyWithKeywords, escalateTier } from "../dist/index.js";
import { MemoryCacheService } from "../dist/services/cache.js";

test("keyword engine picks the right tier", () => {
  assert.equal(classifyWithKeywords("hello, how are you?").tier, "micro");
  assert.equal(classifyWithKeywords("fix this python bug in my function").tier, "coder");
  assert.equal(classifyWithKeywords("prove this theorem step by step").tier, "reasoner");
  assert.equal(classifyWithKeywords("write an essay about the ocean").tier, "general");
});

test("keyword engine keeps scores in range", () => {
  for (const p of ["hi", "x ".repeat(1000), "debug the sql query and optimize the algorithm"]) {
    const r = classifyWithKeywords(p);
    assert.ok(r.score >= 0 && r.score <= 3, `score ${r.score}`);
    assert.ok(r.conf >= 0 && r.conf <= 1, `conf ${r.conf}`);
  }
});

test("router maps tiers to installed models and caches decisions", async () => {
  const router = new IntelligentRouter({ engine: "keyword", models: ["llama3:latest", "codellama:13b"] });
  await router.init();
  const first = await router.processRequest("refactor this javascript function");
  assert.equal(first.modelName, "codellama:13b");
  assert.equal(first.engine, "keyword");
  assert.equal(first.cached, false);
  const second = await router.processRequest("  Refactor this JavaScript   function ");
  assert.equal(second.cached, true);
  assert.equal(second.modelName, first.modelName);
});

test("router falls back to default models when Ollama is offline", async () => {
  const router = new IntelligentRouter({ engine: "keyword", ollamaUrl: "http://127.0.0.1:1" });
  await router.init();
  assert.equal(router.ollamaOnline, false);
  const d = await router.processRequest("write a python script");
  assert.equal(d.modelName, "qwen2.5-coder:7b");
});

test("router uses Laya answers when a Laya model is present", async () => {
  let seen;
  const laya = {
    async systemOne(state, questions) {
      seen = { state, questions };
      return {
        answers: {
          classification: { choice: "reasoner", probabilities: { micro: 0.01, coder: 0.02, reasoner: 0.9, general: 0.07 } },
          complexity: { score: 2.5 }
        }
      };
    }
  };
  const router = new IntelligentRouter({ laya, models: ["deepseek-r1:8b", "llama3:latest"] });
  await router.init();
  const d = await router.processRequest("anything");
  assert.deepEqual(seen.state, { prompt: "anything" });
  assert.deepEqual(Object.keys(seen.questions.classification.criteria), ["micro", "coder", "reasoner", "general"]);
  assert.deepEqual(d, { tier: "reasoner", modelName: "deepseek-r1:8b", complexityScore: "2.50", confidence: "90.0%", engine: "laya", cached: false });
});

test("engine=laya fails loudly when the model cannot load", async () => {
  const router = new IntelligentRouter({ engine: "laya", models: [] });
  // Point the download at an unreachable cache/host so it fails fast.
  process.env.LAYA_CACHE = "/nonexistent-dir-for-test";
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline"); };
  try {
    await assert.rejects(router.init(), /Could not load Laya model/);
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.LAYA_CACHE;
  }
});

test("engine=auto never downloads Laya when it is not cached", async () => {
  process.env.LAYA_CACHE = "/nonexistent-dir-for-test";
  const origFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => { fetched = true; throw new Error("should not fetch"); };
  try {
    const router = new IntelligentRouter({ engine: "auto", models: [] });
    await router.init();
    assert.equal(router.activeEngine, "keyword");
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.LAYA_CACHE;
  }
});

test("escalateTier: complexity moves a pick up", () => {
  assert.equal(escalateTier("micro", 0.3, 1, true), "micro");
  assert.equal(escalateTier("micro", 1.1, 1, true), "general");      // long or code-heavy "chit-chat"
  assert.equal(escalateTier("coder", 1.5, 0.9, true), "coder");
  assert.equal(escalateTier("coder", 2.5, 0.9, true), "reasoner");
  assert.equal(escalateTier("general", 2.4, 0.9, true), "reasoner");
  assert.equal(escalateTier("micro", 2.6, 0.9, true), "reasoner");   // both rules apply
});

test("escalateTier: low confidence moves up one tier, but only when confidence is meaningful", () => {
  assert.equal(escalateTier("micro", 0.3, 0.55, true), "general");
  assert.equal(escalateTier("general", 1, 0.55, true), "reasoner");
  assert.equal(escalateTier("coder", 1.4, 0.55, true), "reasoner");
  assert.equal(escalateTier("reasoner", 2, 0.55, true), "reasoner");
  assert.equal(escalateTier("general", 1, 0.5, false), "general");    // keyword engine matched nothing: no idea, not doubt
  assert.equal(escalateTier("coder", 1.4, 0.6, true), "coder");       // 0.6 is the line; below it escalates
});

test("escalateTier accepts custom limits, and Infinity switches a rule off", () => {
  const off = { microToGeneral: Infinity, toReasoner: Infinity, lowConfidence: -Infinity };
  assert.equal(escalateTier("micro", 2.9, 0.1, true, off), "micro");
  assert.equal(escalateTier("micro", 0.3, 0.7, true, { ...off, lowConfidence: 0.8 }), "general");
  assert.equal(escalateTier("coder", 1.5, 0.9, true, { ...off, toReasoner: 1.4 }), "reasoner");
});

test("classify() returns the raw engine pick, before escalation", async () => {
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await router.init();
  const raw = await router.classify("thanks! " + "please look at the following notes and tell me what you think ".repeat(12));
  assert.equal(raw.tier, "micro");                         // the pick as the engine made it
  assert.equal((await router.processRequest("thanks! " + "please look at the following notes and tell me what you think ".repeat(12))).tier, "general"); // after escalation
});

test("keyword ties go to the more capable tier, and greeting words do not outvote a real task", () => {
  assert.equal(classifyWithKeywords("thanks, now debug the error").tier, "coder");              // was micro
  assert.equal(classifyWithKeywords("Write a thank-you note to my team").tier, "general");      // was micro
  assert.equal(classifyWithKeywords("hey thanks, can you explain recursion").tier, "general");  // 2 greetings vs 1 task word
  assert.equal(classifyWithKeywords("thanks, good morning").tier, "micro");                     // greetings alone are still micro
  assert.equal(classifyWithKeywords("write a function to calculate the total").tier, "reasoner"); // 3-way tie: strongest wins
});

test("keyword engine matches a hint word at the end of a sentence", () => {
  assert.equal(classifyWithKeywords("Is this result trustworthy? Explain the statistics.").tier, "reasoner");
  assert.equal(classifyWithKeywords("Fix the bug.").tier, "coder");
});

test("keyword engine: analysis words route to the reasoner, everyday ones do not", () => {
  assert.equal(classifyWithKeywords("Find the root cause of these intermittent deadlocks under load").tier, "reasoner");
  assert.equal(classifyWithKeywords("How do we make this consumer idempotent?").tier, "reasoner");
  assert.equal(classifyWithKeywords("Draft a LinkedIn post announcing that I was promoted to System Architect").tier, "general");
  assert.equal(classifyWithKeywords("We hit a rollback during the release, please rewrite this email to the team").tier, "general");
});

test("keyword engine: signal is false only when no hint word matched", () => {
  assert.equal(classifyWithKeywords("hello there").signal, true);
  assert.equal(classifyWithKeywords("what is the capital of france").signal, false);
});

test("keyword engine: code blocks raise the complexity score", () => {
  const plain = classifyWithKeywords("look at this");
  const withCode = classifyWithKeywords("look at this\n```\nx = 1\n```");
  assert.ok(withCode.score > plain.score);
});

test("keyword engine knows architecture and security words", () => {
  assert.equal(classifyWithKeywords("Design a distributed rate limiter with Redis and explain the tradeoffs").tier, "reasoner");
  assert.equal(classifyWithKeywords("Review my pull request for security issues").tier, "reasoner");
  assert.equal(classifyWithKeywords("Why does my React component re-render on every keystroke?").tier, "coder");
});

test("router escalates a long no-keyword prompt off the cheap tier, and escalation can be turned off", async () => {
  const long = "please look at the following notes and tell me what you think ".repeat(12); // ~130 words, no hint words
  const on = new IntelligentRouter({ engine: "keyword", models: [] });
  await on.init();
  const off = new IntelligentRouter({ engine: "keyword", models: [], escalate: false });
  await off.init();
  assert.equal((await on.processRequest("thanks! " + long)).tier, "general");
  assert.equal((await off.processRequest("thanks! " + long)).tier, "micro");
});

test("router: Laya's low confidence escalates the tier it picked", async () => {
  const laya = {
    async systemOne() {
      return { answers: { classification: { choice: "coder", probabilities: { micro: 0.2, coder: 0.45, reasoner: 0.2, general: 0.15 } }, complexity: { score: 1.2 } } };
    }
  };
  const router = new IntelligentRouter({ laya, models: ["deepseek-r1:8b", "qwen2.5-coder:7b"] });
  await router.init();
  const d = await router.processRequest("something ambiguous");
  assert.equal(d.tier, "reasoner");
  assert.equal(d.modelName, "deepseek-r1:8b");
  assert.equal(d.confidence, "45.0%"); // the engine's own confidence is reported as it was
});

test("empty prompt is rejected", async () => {
  const router = new IntelligentRouter({ engine: "keyword", models: [] });
  await assert.rejects(router.processRequest("   "), /empty/);
});

test("cache evicts oldest entries", () => {
  const cache = new MemoryCacheService(2);
  cache.set("a", 1); cache.set("b", 2); cache.set("c", 3);
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.size, 2);
});
