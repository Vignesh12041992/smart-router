# Routing eval

Measures whether prompts reach the right model, and what that costs.

```
npm run eval                                   # keyword engine, needs no download
npm run eval -- --engine laya                  # Laya engine (run `smart-router download` first; see LAYA.md)
npm run eval -- --from evals/results/raw-laya.json --sweep --misses
```

First time with Laya? Follow [LAYA.md](LAYA.md).

Each run saves the engine's raw answers (tier, complexity score, confidence) to `evals/results/raw-<engine>.json`.
`--from` re-scores those saved answers, so tuning thresholds with `--sweep` needs no model and takes a second.

## What the numbers mean

- **UNDER**: the prompt went to a cheaper model than its label needs. This is the quality risk.
- **over**: it went to a pricier model than needed. This is wasted money.
- `coder` and `general` both map to Sonnet by default, so confusing those two costs nothing and counts as correct at model level.
- **cost vs always-Opus** uses `pricing.json`. A policy can be cheaper than *perfect* routing only by under-routing, so always read cost together with UNDER.
- Output length comes from the labelled tier and input from prompt length plus `--context-tokens` (default 1000). These are assumptions: edit `pricing.json`.

## Labelling rule

`expected` is the **cheapest tier that would answer the prompt well**, not the tier a keyword suggests.
Prompts with `"kind": "edge"` are deliberately awkward (short but hard, long but easy, misleading words).

## Adding your own prompts

Add real prompts from your own use to `prompts.json` (`id`, `expected`, `prompt`) and re-run. A hundred prompts labelled by one
person is a small sample, so change the defaults in `src/services/router.ts` only when your own data agrees with the sweep.
