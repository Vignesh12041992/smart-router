import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const read = f => JSON.parse(readFileSync(new URL(`../evals/${f}`, import.meta.url), "utf8"));

test("eval prompt set is well formed", () => {
  const prompts = read("prompts.json");
  const tiers = ["micro", "general", "coder", "reasoner"];
  assert.equal(new Set(prompts.map(p => p.id)).size, prompts.length, "ids are unique");
  for (const p of prompts) {
    assert.ok(tiers.includes(p.expected), `${p.id} has a valid label`);
    assert.ok(typeof p.prompt === "string" && p.prompt.trim(), `${p.id} has a prompt`);
  }
  for (const t of tiers) assert.ok(prompts.filter(p => p.expected === t).length >= 20, `enough ${t} prompts`);
  assert.ok(prompts.some(p => p.kind === "edge"), "has edge cases");
});

test("pricing covers every model a scenario uses", () => {
  const pricing = read("pricing.json");
  for (const scenario of Object.values(pricing.scenarios))
    for (const model of Object.values(scenario)) assert.ok(pricing.models[model], `${model} has a price`);
  assert.ok(pricing.models[pricing.baseline], "baseline has a price");
});

test("eval runner produces a report with the keyword engine and a sweep", () => {
  const out = execFileSync(process.execPath, ["evals/run.mjs", "--sweep"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(out, /# Routing eval: keyword engine, set: all, \d+ prompts/);
  assert.match(out, /No escalation \(raw engine pick\)/);
  assert.match(out, /Threshold sweep/);
  assert.match(out, /\(includes current\)/);
});
