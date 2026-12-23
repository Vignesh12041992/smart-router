#!/usr/bin/env node
// Routing eval: runs the labelled prompts through the router and reports where they land, how often that
// matches the label, and what it costs compared with sending everything to Opus.
//
//   npm run eval                          keyword engine (needs no download)
//   npm run eval -- --engine laya         Laya engine (needs `smart-router download`); saves raw scores
//   npm run eval -- --from evals/results/raw-laya.json --sweep    re-score saved raw scores, no model needed
//
// Options: --engine keyword|laya  --set original|holdout|all  --from <raw.json>  --sweep  --misses  --context-tokens N  --json
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IntelligentRouter, escalateTier, ESCALATION } from "../dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = n => args.includes(`--${n}`);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };

const allPrompts = JSON.parse(readFileSync(path.join(here, "prompts.json"), "utf8"));
// --set original|holdout|all. Holdout prompts were written before the keyword lists were tuned, to catch over-fitting.
const setName = opt("set", "all");
const prompts = allPrompts.filter(p => setName === "all" || (p.set ?? "original") === setName);
const pricing = JSON.parse(readFileSync(path.join(here, "pricing.json"), "utf8"));
const contextTokens = Number(opt("context-tokens", pricing.contextTokens));
const TIERS = ["micro", "general", "coder", "reasoner"];

// 1. Raw engine answers (tier, score, confidence, signal) for every prompt.
async function collectRaw(engine) {
  const router = new IntelligentRouter({ engine, models: [], log: m => console.error(m) });
  await router.init();
  if (engine === "laya" && router.activeEngine !== "laya") throw new Error("Laya did not load. Run: smart-router download");
  const rows = [];
  for (const p of allPrompts) rows.push({ id: p.id, ...(await router.classify(p.prompt)) });
  await router.close();
  return { engine, createdAt: new Date().toISOString(), rows };
}

let raw;
const from = opt("from");
if (from) raw = JSON.parse(readFileSync(from, "utf8"));
else {
  raw = await collectRaw(opt("engine", "keyword"));
  const out = path.join(here, "results", `raw-${raw.engine}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(raw, null, 1));
  console.error(`Saved raw ${raw.engine} scores to ${path.relative(process.cwd(), out)}`);
}
const rawById = new Map(raw.rows.map(r => [r.id, r]));
if (prompts.some(p => !rawById.has(p.id))) throw new Error("Raw results do not cover every prompt in prompts.json. Re-run without --from.");

// 2. Scoring one policy = one set of escalation limits (null = escalation off).
const OFF = { microToGeneral: Infinity, toReasoner: Infinity, lowConfidence: -Infinity };
const tokensIn = p => Math.ceil(p.prompt.length / 4) + contextTokens;
const scenarios = pricing.scenarios;
const price = (model, kind) => pricing.models[model][kind];
const cost = (model, p) => (tokensIn(p) * price(model, "input") + pricing.outputTokens[p.expected] * price(model, "output")) / 1e6;

function score(limits, scenario) {
  const map = scenarios[scenario];
  const rank = t => price(map[t], "output");
  const res = { tiers: Object.fromEntries(TIERS.map(t => [t, 0])), exact: 0, under: 0, over: 0, modelOk: 0, cost: 0, oracle: 0, opus: 0, matrix: {}, miss: [] };
  for (const p of prompts) {
    const r = rawById.get(p.id);
    const final = limits ? escalateTier(r.tier, r.score, r.conf, r.signal, limits) : r.tier;
    res.tiers[final]++;
    res.matrix[p.expected] ??= Object.fromEntries(TIERS.map(t => [t, 0]));
    res.matrix[p.expected][final]++;
    if (final === p.expected) res.exact++;
    const d = rank(final) - rank(p.expected);
    if (d < 0) res.under++; else if (d > 0) res.over++; else res.modelOk++;
    res.cost += cost(map[final], p);
    res.oracle += cost(map[p.expected], p);
    res.opus += cost(pricing.baseline, p);
    if (d !== 0 || final !== p.expected) res.miss.push({ id: p.id, expected: p.expected, got: final, model: d < 0 ? "UNDER" : d > 0 ? "over" : "ok", prompt: p.prompt.replace(/\s+/g, " ").slice(0, 70), conf: +r.conf.toFixed(2), score: +r.score.toFixed(2) });
  }
  return res;
}

const usd = n => "$" + n.toFixed(n < 0.1 ? 4 : 3);
const pct = (a, b) => (100 * a / b).toFixed(0) + "%";
const N = prompts.length;
const limitsText = l => !l ? "off" : `conf<${l.lowConfidence}, micro>=${l.microToGeneral}, reasoner>=${l.toReasoner}`.replace(/Infinity|-Infinity/g, "off");

const policies = [
  ["No escalation (raw engine pick)", null],
  [`Current defaults (${limitsText(ESCALATION)})`, ESCALATION]
];
const scenarioName = Object.keys(scenarios)[0];
const out = { engine: raw.engine, prompts: N, contextTokens, policies: [] };

console.log(`# Routing eval: ${raw.engine} engine, set: ${setName}, ${N} prompts (${TIERS.map(t => `${prompts.filter(p => p.expected === t).length} ${t}`).join(", ")})\n`);
console.log(`Prices: ${scenarioName}. Input per prompt = prompt + ${contextTokens} context tokens; output length set by the labelled tier (${JSON.stringify(pricing.outputTokens)}).`);
console.log(`"UNDER" = routed to a cheaper model than the label needs (quality risk). "over" = pricier than needed (wasted money). coder and general share Sonnet, so confusing them is free.\n`);
console.log("| Policy | micro | general | coder | reasoner | exact tier | UNDER | over | cost | vs always-Opus |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const [name, limits] of policies) {
  const s = score(limits, scenarioName);
  out.policies.push({ name, ...s });
  console.log(`| ${name} | ${TIERS.map(t => s.tiers[t]).join(" | ")} | ${pct(s.exact, N)} | ${s.under} | ${s.over} | ${usd(s.cost)} | ${pct(s.cost, s.opus)} of ${usd(s.opus)} |`);
}
const ref = score(ESCALATION, scenarioName);
console.log(`\nPerfect routing (every prompt to its labelled tier) would cost ${usd(ref.oracle)} (${pct(ref.oracle, ref.opus)} of always-Opus). A policy can cost LESS than perfect only by sending hard prompts to cheaper models, so read cost together with UNDER.`);
for (const sc of Object.keys(scenarios).slice(1)) {
  const s = score(ESCALATION, sc);
  console.log(`Same routing, scenario "${sc}": ${usd(s.cost)} (${pct(s.cost, s.opus)} of always-Opus).`);
}

const m = ref.matrix;
console.log(`\n## Where each labelled tier landed (current defaults)\n`);
console.log("| labelled \\ routed | micro | general | coder | reasoner |\n|---|---|---|---|---|");
for (const t of TIERS) console.log(`| **${t}** | ${TIERS.map(x => m[t][x]).join(" | ")} |`);

if (flag("misses") || !flag("sweep")) {
  const bad = ref.miss.filter(x => x.model !== "ok");
  console.log(`\n## Prompts routed to the wrong model (current defaults): ${bad.length} of ${N}\n`);
  console.log("| id | label | routed | | conf | score | prompt |\n|---|---|---|---|---|---|---|");
  for (const x of bad) console.log(`| ${x.id} | ${x.expected} | ${x.got} | ${x.model} | ${x.conf} | ${x.score} | ${x.prompt.replace(/\|/g, "/")} |`);
}

// 3. Threshold sweep: every combination, best first (fewest UNDER, then cheapest).
if (flag("sweep")) {
  const rows = [];
  for (const lowConfidence of [-Infinity, 0.5, 0.6, 0.7, 0.8, 0.9])
    for (const microToGeneral of [Infinity, 0.6, 0.8, 1.0, 1.4])
      for (const toReasoner of [Infinity, 2.0, 2.4, 2.8]) {
        const limits = { lowConfidence, microToGeneral, toReasoner };
        const s = score(limits, scenarioName);
        rows.push({ limits, ...s });
      }
  rows.sort((a, b) => a.under - b.under || a.cost - b.cost);
  const isCurrent = l => l.lowConfidence === ESCALATION.lowConfidence && l.microToGeneral === ESCALATION.microToGeneral && l.toReasoner === ESCALATION.toReasoner;
  // Many settings give identical routing on this data. Keep the first of each distinct outcome and count the rest.
  const sig = r => JSON.stringify([r.tiers, r.under, r.over, r.matrix]);
  const groups = new Map();
  for (const r of rows) { const k = sig(r); if (!groups.has(k)) groups.set(k, { first: r, n: 0, current: false }); const g = groups.get(k); g.n++; if (isCurrent(r.limits)) g.current = true; }
  const distinct = [...groups.values()];
  console.log(`\n## Threshold sweep: ${rows.length} settings tried, ${distinct.length} distinct outcomes (best 10 by fewest UNDER, then lowest cost)\n`);
  console.log("| example setting (low-conf / micro->general / to reasoner) | settings with this result | micro | general | coder | reasoner | UNDER | over | cost vs Opus |\n|---|---|---|---|---|---|---|---|---|");
  const f = v => (Math.abs(v) === Infinity ? "off" : v);
  const shown = distinct.slice(0, 10);
  const cur = distinct.find(g => g.current);
  if (!shown.includes(cur)) shown.push(cur);
  for (const g of shown) {
    const r = g.first, l = r.limits;
    console.log(`| ${f(l.lowConfidence)} / ${f(l.microToGeneral)} / ${f(l.toReasoner)} | ${g.n} | ${TIERS.map(t => r.tiers[t]).join(" | ")} | ${r.under} | ${r.over} | ${pct(r.cost, r.opus)}${g.current ? " **(includes current)**" : ""} |`);
  }
  console.log(`\nCaution: ${N} prompts labelled by one person is a small sample. Treat the sweep as a direction, not a final answer, and add your own real prompts to evals/prompts.json before changing defaults.`);
  out.sweep = distinct.slice(0, 10).map(g => ({ limits: g.first.limits, settings: g.n, tiers: g.first.tiers, under: g.first.under, over: g.first.over, cost: g.first.cost }));
}
if (flag("json")) writeFileSync(path.join(here, "results", `report-${raw.engine}.json`), JSON.stringify(out, null, 1));
