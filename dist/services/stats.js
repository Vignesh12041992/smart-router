/**
 * Usage and savings counters, kept in memory while Smart Router runs.
 * Token counts come from the `usage` block the model returns; nothing about the prompts is stored.
 */
/** USD per million tokens. Matched by a piece of the model id, so "anthropic/claude-opus-5-5" works too. */
export const PRICES = [
    { match: "haiku-5-5", input: 0.10, output: 0.50 },
    { match: "haiku-4-5", input: 1.00, output: 5.00 },
    { match: "sonnet-5-5", input: 2.00, output: 10.00 },
    { match: "opus-5-5", input: 4.00, output: 20.00 }
];
/** What "everything on the strongest model" would have cost. Change with SMART_ROUTER_BASELINE_MODEL. */
export const DEFAULT_BASELINE = "claude-opus-5-5";
export function priceOf(model) {
    const m = model.toLowerCase();
    return PRICES.find(p => m.includes(p.match));
}
/**
 * Reads token counts out of a reply, streamed or not. `head` and `tail` are the first and last part of the
 * reply: Anthropic reports input tokens at the start of a stream and the final output count at the end.
 */
export function usageFromReply(head, tail) {
    const text = `${head}\n${tail}`;
    const nums = (re) => [...text.matchAll(re)].map(m => Number(m[1]));
    const first = (a) => a[0];
    const last = (a) => a[a.length - 1];
    const cache = (name) => first(nums(new RegExp(`"${name}"\\s*:\\s*(\\d+)`, "g"))) ?? 0;
    const inA = first(nums(/"input_tokens"\s*:\s*(\d+)/g));
    const outA = last(nums(/"output_tokens"\s*:\s*(\d+)/g));
    if (inA !== undefined || outA !== undefined) {
        // Cached input is billed at other rates; counting it as normal input keeps the estimate on the safe side.
        return { input: (inA ?? 0) + cache("cache_creation_input_tokens") + cache("cache_read_input_tokens"), output: outA ?? 0 };
    }
    const inO = first(nums(/"prompt_tokens"\s*:\s*(\d+)/g));
    const outO = last(nums(/"completion_tokens"\s*:\s*(\d+)/g));
    if (inO !== undefined || outO !== undefined)
        return { input: inO ?? 0, output: outO ?? 0 };
    return undefined;
}
const empty = () => ({ requests: 0, inputTokens: 0, outputTokens: 0, cost: 0 });
export class UsageStats {
    baseline;
    since = new Date();
    total = empty();
    byTier = new Map();
    byModel = new Map();
    baselineCost = 0;
    pricedCost = 0;
    unpriced = 0;
    noUsage = 0;
    fallbacks = 0;
    forced = 0;
    constructor(baseline = process.env.SMART_ROUTER_BASELINE_MODEL || DEFAULT_BASELINE) {
        this.baseline = baseline;
    }
    record(r) {
        if (r.fellBack)
            this.fallbacks++;
        if (r.forced)
            this.forced++;
        const add = (map, key, cost) => {
            const b = map.get(key) ?? empty();
            b.requests++;
            b.inputTokens += r.usage?.input ?? 0;
            b.outputTokens += r.usage?.output ?? 0;
            b.cost += cost;
            map.set(key, b);
        };
        const price = priceOf(r.model);
        const base = priceOf(this.baseline);
        const cost = r.usage && price ? (r.usage.input * price.input + r.usage.output * price.output) / 1e6 : 0;
        if (!r.usage)
            this.noUsage++;
        else if (!price || !base)
            this.unpriced++;
        else {
            this.pricedCost += cost;
            this.baselineCost += (r.usage.input * base.input + r.usage.output * base.output) / 1e6;
        }
        add(this.byTier, r.tier, cost);
        add(this.byModel, r.model, cost);
        this.total.requests++;
        this.total.inputTokens += r.usage?.input ?? 0;
        this.total.outputTokens += r.usage?.output ?? 0;
        this.total.cost += cost;
    }
    snapshot() {
        const round = (n) => Math.round(n * 1e6) / 1e6;
        const obj = (m) => Object.fromEntries([...m].map(([k, v]) => [k, { ...v, cost: round(v.cost) }]));
        const saved = this.baselineCost - this.pricedCost;
        return {
            since: this.since.toISOString(),
            requests: this.total.requests,
            inputTokens: this.total.inputTokens,
            outputTokens: this.total.outputTokens,
            costUsd: round(this.total.cost),
            // Compared only over requests whose model has a known price and that reported token counts.
            baselineModel: this.baseline,
            baselineCostUsd: round(this.baselineCost),
            savedUsd: round(saved),
            savedPercent: this.baselineCost > 0 ? Math.round((saved / this.baselineCost) * 1000) / 10 : 0,
            fallbacks: this.fallbacks,
            forced: this.forced,
            requestsWithoutUsage: this.noUsage,
            requestsWithoutPrice: this.unpriced,
            byTier: obj(this.byTier),
            byModel: obj(this.byModel)
        };
    }
    reset() { Object.assign(this, new UsageStats(this.baseline)); }
}
