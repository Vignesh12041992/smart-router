import type { Express, Request } from "express";
import { type TierKey } from "./config/registry.js";
import type { IntelligentRouter } from "./services/router.js";
import { UsageStats } from "./services/stats.js";
import { type ConversationMemory } from "./services/memory.js";
/**
 * Where Claude Code requests (/v1/messages) go:
 *   "anthropic"  - straight to Anthropic with the tool's OWN login. No extra key. (default)
 *   "openrouter" - to OpenRouter with an OpenRouter key.
 */
export type ClaudeProvider = "anthropic" | "openrouter";
export interface ProxyOptions {
    claudeProvider?: ClaudeProvider;
    /** Anthropic API base, e.g. https://api.anthropic.com/v1 */
    anthropicUrl?: string;
    /** Claude model for each tier (anthropic provider). */
    claudeModels?: Record<TierKey, string>;
    /** OpenRouter API base, e.g. https://openrouter.ai/api/v1 */
    upstreamUrl?: string;
    /** Used when the client does not send its own OpenRouter key. */
    apiKey?: string;
    /** Model for each tier. */
    models?: Record<TierKey, string>;
    /**
     * Conversation memory, so a model switch mid-conversation keeps the context.
     * Defaults to the built-in store (see memoryFromEnv). false turns it off.
     */
    memory?: ConversationMemory | false;
    /** Let callers from other computers use the server's OpenRouter key. Default off; SMART_ROUTER_SHARE_KEY=on turns it on. */
    shareKey?: boolean;
    /**
     * When a routed Opus (reasoner) request is rate limited or fails (429, 5xx) before any answer has started,
     * retry once on the general model. Default on; SMART_ROUTER_FALLBACK=off turns it off.
     */
    fallback?: boolean;
    /** Where to count tokens and cost per request (served at /api/stats). A new one is made if not given. */
    stats?: UsageStats;
}
/** Overloaded (529), rate limited (429) and server errors can clear on another model. A bad request (4xx) will not. */
/** True when the request comes from this computer (127.0.0.0/8, ::1, or the IPv4-mapped form of those). */
export declare function isLocalAddress(addr: string | undefined): boolean;
/**
 * Reads the X-Smart-Router-Force header: a tier (micro, general, coder, reasoner) or a Claude family name
 * (haiku, sonnet, opus). Empty or "auto" means route normally. Anything else is an error, so a typo is
 * not silently ignored and the request quietly goes to the wrong model.
 */
export declare function parseForce(value: unknown): {
    tier?: TierKey;
    error?: string;
};
/**
 * Adds the endpoints coding tools talk to:
 *   POST /v1/chat/completions  OpenAI format  (Copilot, Devin, Cursor, Continue, Aider, ...)
 *   POST /v1/messages          Anthropic format (Claude Code) - uses Claude Code's own login by default
 *   GET  /v1/models
 * Each request is routed to a tier, then forwarded to OpenRouter. Streaming is passed straight through.
 */
export declare function mountProxy(app: Express, router: IntelligentRouter, opts?: ProxyOptions): void;
/**
 * Claude Code shapes its request for the model it asked for (often Opus). When smart-router sends it to
 * Haiku instead, settings Haiku does not accept are adjusted, or the request fails with a 400:
 *   max_tokens above 64K, adaptive thinking, output_config.effort, and system messages inside "messages".
 * Sonnet and Opus accept what Claude Code sends, so other models are left as they are.
 */
export declare function fitToClaudeModel(body: any, model: string): any;
/**
 * Rough token count of a request: ~4 characters per token over the text. Images and PDFs count as
 * ~1600 tokens each (their base64 is far longer than what they cost), and thinking signatures are skipped.
 */
export declare function estimateTokens(body: unknown): number;
/** Text of the last user message. Handles plain strings and content-part arrays (OpenAI and Anthropic). */
export declare function lastUserText(messages: any[]): string;
/** A stable id for "this tool on this machine". The key is hashed, so it never shows in logs, headers or stores. */
export declare function clientSession(req: Pick<Request, "ip" | "headers">): string;
