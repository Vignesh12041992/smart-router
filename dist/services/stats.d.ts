/**
 * Usage and savings counters, kept in memory while Smart Router runs.
 * Token counts come from the `usage` block the model returns; nothing about the prompts is stored.
 */
/** USD per million tokens. Matched by a piece of the model id, so "anthropic/claude-opus-5-5" works too. */
export declare const PRICES: Array<{
    match: string;
    input: number;
    output: number;
}>;
/** What "everything on the strongest model" would have cost. Change with SMART_ROUTER_BASELINE_MODEL. */
export declare const DEFAULT_BASELINE = "claude-opus-5-5";
export declare function priceOf(model: string): {
    input: number;
    output: number;
} | undefined;
export interface Usage {
    input: number;
    output: number;
}
/**
 * Reads token counts out of a reply, streamed or not. `head` and `tail` are the first and last part of the
 * reply: Anthropic reports input tokens at the start of a stream and the final output count at the end.
 */
export declare function usageFromReply(head: string, tail: string): Usage | undefined;
export declare class UsageStats {
    private baseline;
    private since;
    private total;
    private byTier;
    private byModel;
    private baselineCost;
    private pricedCost;
    private unpriced;
    private noUsage;
    private fallbacks;
    private forced;
    constructor(baseline?: string);
    record(r: {
        tier: string;
        model: string;
        usage?: Usage;
        fellBack?: boolean;
        forced?: boolean;
    }): void;
    snapshot(): {
        since: string;
        requests: number;
        inputTokens: number;
        outputTokens: number;
        costUsd: number;
        baselineModel: string;
        baselineCostUsd: number;
        savedUsd: number;
        savedPercent: number;
        fallbacks: number;
        forced: number;
        requestsWithoutUsage: number;
        requestsWithoutPrice: number;
        byTier: {
            [k: string]: {
                cost: number;
                requests: number;
                inputTokens: number;
                outputTokens: number;
            };
        };
        byModel: {
            [k: string]: {
                cost: number;
                requests: number;
                inputTokens: number;
                outputTokens: number;
            };
        };
    };
    reset(): void;
}
