import { type TierKey } from "../config/registry.js";
/**
 * "laya"    - use the Laya model (needs `smart-router download` first; ~2 GB).
 * "keyword" - fast offline word matching, no download.
 * "auto"    - use Laya if it is already downloaded, otherwise keyword. Never downloads.
 */
export type Engine = "auto" | "laya" | "keyword";
export interface RouteDecision {
    tier: TierKey;
    modelName: string;
    complexityScore: string;
    confidence: string;
    engine: "laya" | "keyword";
    cached: boolean;
}
export interface RouterOptions {
    engine?: Engine;
    /**
     * Move prompts up a tier when they look harder than their keywords suggest (long, code-heavy, or
     * the engine is unsure). Default on. SMART_ROUTER_ESCALATE=off turns it off.
     */
    escalate?: boolean;
    ollamaUrl?: string;
    /** Skip asking Ollama for installed models (useful for tests). */
    models?: string[];
    /** Print progress messages (goes to stderr so stdout stays clean). */
    log?: (msg: string) => void;
    /** Inject a Laya-like object (used by tests). */
    laya?: LayaLike;
}
export interface LayaLike {
    systemOne(state: unknown, questions: any): Promise<any>;
    close?(): Promise<void>;
}
export interface EscalationLimits {
    microToGeneral: number;
    toReasoner: number;
    lowConfidence: number;
}
/** Complexity runs 0 to 3. Confidence runs 0 to 1. Use Infinity (or -Infinity for confidence) to switch a rule off. */
export declare const ESCALATION: EscalationLimits;
/**
 * Moves a pick up when it looks too easy for the prompt. Cheap models are where a wrong pick hurts
 * most, so doubt resolves upward. `trusted` says whether `conf` means something: always true for Laya,
 * and for keywords only when at least one hint word matched (no match is "no idea", not "unsure").
 */
export declare function escalateTier(tier: TierKey, score: number, conf: number, trusted: boolean, limits?: EscalationLimits): TierKey;
export declare class IntelligentRouter {
    private opts;
    readonly ollamaUrl: string;
    private engine;
    private escalate;
    private laya?;
    private cache;
    private log;
    ollamaModels: string[];
    ollamaOnline: boolean;
    constructor(opts?: RouterOptions);
    get activeEngine(): "laya" | "keyword";
    init(): Promise<void>;
    refreshModels(): Promise<void>;
    processRequest(prompt: string): Promise<RouteDecision>;
    /**
     * The engine's raw answer before escalation or caching: tier, complexity score (0 to 3), confidence (0 to 1),
     * and whether that confidence is meaningful. The eval runner saves these so thresholds can be tuned offline.
     */
    classify(prompt: string): Promise<{
        tier: TierKey;
        score: number;
        conf: number;
        signal: boolean;
    }>;
    close(): Promise<void>;
    private classifyWithLaya;
    /** Picks the best installed Ollama model for a tier. */
    matchModel(tierKey: TierKey): string;
}
/**
 * Offline router: counts hint words per tier and estimates complexity from length, code blocks and keywords.
 * `signal` is false when no hint word matched, so the confidence is a guess and should not trigger escalation.
 */
export declare function classifyWithKeywords(prompt: string): {
    tier: TierKey;
    score: number;
    conf: number;
    signal: boolean;
};
/** True when every file of the Laya bundle is already in the local cache. */
export declare function isLayaDownloaded(laya: {
    defaultCacheDir(): string;
    DEFAULT_REPO: string;
    BUNDLE_FILES: readonly string[];
}): boolean;
