import { DEFAULT_MODELS, DEFAULT_OLLAMA_URL, ROUTING_TIERS, type TierKey } from "../config/registry.js";
import { MemoryCacheService } from "./cache.js";
import { listOllamaModels } from "./ollama.js";
import { importLaya } from "./laya.js";
import { existsSync } from "fs";
import path from "path";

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

const COMPLEXITY_LEVELS = ["conversational", "scripts", "architecture", "deep multi-step reasoning"];

export interface EscalationLimits {
  microToGeneral: number;
  toReasoner: number;
  lowConfidence: number;
}

/** Complexity runs 0 to 3. Confidence runs 0 to 1. Use Infinity (or -Infinity for confidence) to switch a rule off. */
export const ESCALATION: EscalationLimits = {
  /** A "chit-chat" pick this complex (long, or has a code block) is not chit-chat: move to general. */
  microToGeneral: 1.0,
  /** This complex goes to the reasoner whatever the keywords said. */
  toReasoner: 2.4,
  /** Below this confidence, move up one tier. */
  lowConfidence: 0.6
};

/** Ability order, used to break keyword ties toward the stronger tier. */
const TIER_RANK: Record<TierKey, number> = { micro: 0, general: 1, coder: 2, reasoner: 3 };

/** One step up in cost and ability. */
const NEXT_TIER: Record<TierKey, TierKey> = { micro: "general", general: "reasoner", coder: "reasoner", reasoner: "reasoner" };

/**
 * Moves a pick up when it looks too easy for the prompt. Cheap models are where a wrong pick hurts
 * most, so doubt resolves upward. `trusted` says whether `conf` means something: always true for Laya,
 * and for keywords only when at least one hint word matched (no match is "no idea", not "unsure").
 */
export function escalateTier(
  tier: TierKey,
  score: number,
  conf: number,
  trusted: boolean,
  limits: EscalationLimits = ESCALATION
): TierKey {
  let out = tier;
  if (trusted && conf < limits.lowConfidence) out = NEXT_TIER[out];
  if (out === "micro" && score >= limits.microToGeneral) out = "general";
  if (out !== "reasoner" && score >= limits.toReasoner) out = "reasoner";
  return out;
}

export class IntelligentRouter {
  readonly ollamaUrl: string;
  private engine: Engine;
  private escalate: boolean;
  private laya?: LayaLike;
  private cache = new MemoryCacheService<Omit<RouteDecision, "cached">>();
  private log: (msg: string) => void;
  ollamaModels: string[] = [];
  ollamaOnline = false;

  constructor(private opts: RouterOptions = {}) {
    this.engine = opts.engine ?? "auto";
    this.escalate = opts.escalate ?? !/^(off|false|0|no)$/i.test(process.env.SMART_ROUTER_ESCALATE ?? "");
    this.ollamaUrl = opts.ollamaUrl ?? DEFAULT_OLLAMA_URL;
    this.log = opts.log ?? (() => {});
    this.laya = opts.laya;
  }

  get activeEngine(): "laya" | "keyword" {
    return this.laya ? "laya" : "keyword";
  }

  async init(): Promise<void> {
    await this.refreshModels();
    if (this.laya || this.engine === "keyword") return;

    try {
      const layaPkg = await importLaya();
      // "auto" never starts the big download by itself; only "laya" or `smart-router download` does.
      if (this.engine === "auto" && !isLayaDownloaded(layaPkg)) {
        this.log("Using the fast keyword engine. For AI routing, run once: smart-router download");
        return;
      }
      this.log(this.engine === "laya" ? "Loading Laya model (first run downloads ~1.7 GB)..." : "Loading Laya model...");
      const { Laya } = layaPkg;
      this.laya = await Laya.load({
        onProgress: progressPrinter(this.log)
      });
      this.log("Laya model ready.");
    } catch (err: any) {
      if (this.engine === "laya") throw new Error(`Could not load Laya model: ${err?.message ?? err}`);
      this.log(`Laya unavailable (${err?.message ?? err}). Using keyword engine instead.`);
    }
  }

  async refreshModels(): Promise<void> {
    if (this.opts.models) {
      this.ollamaModels = this.opts.models;
      this.ollamaOnline = true;
      return;
    }
    try {
      this.ollamaModels = await listOllamaModels(this.ollamaUrl);
      this.ollamaOnline = true;
    } catch {
      this.ollamaOnline = false;
      this.ollamaModels = [];
    }
  }

  async processRequest(prompt: string): Promise<RouteDecision> {
    if (!prompt || !prompt.trim()) throw new Error("Prompt is empty.");

    const cached = this.cache.get(prompt);
    if (cached) return { ...cached, cached: true };

    const picked = await this.classify(prompt);
    const { score, conf } = picked;
    const tier = this.escalate ? escalateTier(picked.tier, score, conf, picked.signal) : picked.tier;
    const decision = {
      tier,
      modelName: this.matchModel(tier),
      complexityScore: score.toFixed(2),
      confidence: (conf * 100).toFixed(1) + "%",
      engine: this.activeEngine
    };
    this.cache.set(prompt, decision);
    return { ...decision, cached: false };
  }

  /**
   * The engine's raw answer before escalation or caching: tier, complexity score (0 to 3), confidence (0 to 1),
   * and whether that confidence is meaningful. The eval runner saves these so thresholds can be tuned offline.
   */
  async classify(prompt: string): Promise<{ tier: TierKey; score: number; conf: number; signal: boolean }> {
    return this.laya ? this.classifyWithLaya(prompt) : classifyWithKeywords(prompt);
  }

  async close(): Promise<void> {
    await this.laya?.close?.();
  }

  private async classifyWithLaya(prompt: string) {
    const criteria: Record<string, string> = {};
    ROUTING_TIERS.forEach(t => { criteria[t.key] = t.description; });

    const result = await this.laya!.systemOne(
      { prompt },
      {
        classification: { type: "choice", instructions: "Map core programming or context domain.", criteria },
        complexity: { type: "score", instructions: "Rate the technical density required.", criteria: COMPLEXITY_LEVELS }
      }
    );
    const tier = result.answers.classification.choice as TierKey;
    return {
      tier,
      score: Number(result.answers.complexity.score),
      conf: Number(result.answers.classification.probabilities[tier]),
      signal: true // Laya's probabilities are real, so low confidence is meaningful
    };
  }

  /** Picks the best installed Ollama model for a tier. */
  matchModel(tierKey: TierKey): string {
    const models = this.ollamaModels.length > 0 ? this.ollamaModels : DEFAULT_MODELS;
    const tier = ROUTING_TIERS.find(t => t.key === tierKey);
    for (const kw of tier?.fallbackKeywords ?? []) {
      const found = models.find(m => m.toLowerCase().includes(kw.toLowerCase()));
      if (found) return found;
    }
    return models[0];
  }
}

/**
 * Offline router: counts hint words per tier and estimates complexity from length, code blocks and keywords.
 * `signal` is false when no hint word matched, so the confidence is a guess and should not trigger escalation.
 */
export function classifyWithKeywords(prompt: string): { tier: TierKey; score: number; conf: number; signal: boolean } {
  const text = ` ${prompt.toLowerCase().replace(/[^a-z0-9+#.\s]/g, " ").replace(/\.(?=\s|$)/g, " ").replace(/\s+/g, " ")} `;
  const counts = ROUTING_TIERS.map(t => ({
    key: t.key,
    hits: t.hintWords.filter(w => text.includes(` ${w} `) || text.includes(` ${w}s `)).length
  }));

  const words = prompt.trim().split(/\s+/).length;
  // Greeting words ("thanks", "hi") often sit in front of a real request, so they only count when nothing else matched.
  const real = counts.filter(c => c.key !== "micro");
  const realTotal = real.reduce((sum, c) => sum + c.hits, 0);
  const pool = realTotal > 0 ? real : counts;
  const total = realTotal > 0 ? realTotal : counts.reduce((sum, c) => sum + c.hits, 0);
  // Ties go to the more capable tier: a wrong cheap pick costs more than a wrong expensive one.
  let best = pool.reduce((a, b) => (b.hits > a.hits || (b.hits === a.hits && TIER_RANK[b.key] > TIER_RANK[a.key]) ? b : a));
  if (best.hits === 0) best = { key: words <= 6 ? "micro" : "general", hits: 0 };

  const conf = total === 0 ? 0.5 : 0.5 + 0.5 * (best.hits / total);

  const base = { micro: 0.3, general: 1.0, coder: 1.4, reasoner: 2.0 }[best.key];
  const lengthBoost = Math.min(1, words / 150);
  const codeBoost = prompt.includes("```") ? 0.4 : 0; // pasted code is harder than a question about it
  const score = Math.min(3, base + lengthBoost + codeBoost);

  return { tier: best.key, score, conf, signal: total > 0 };
}

/** True when every file of the Laya bundle is already in the local cache. */
export function isLayaDownloaded(laya: {
  defaultCacheDir(): string;
  DEFAULT_REPO: string;
  BUNDLE_FILES: readonly string[];
}): boolean {
  const dir = path.join(laya.defaultCacheDir(), laya.DEFAULT_REPO.replace("/", "--"), "main");
  return laya.BUNDLE_FILES.every(f => existsSync(path.join(dir, f)));
}

function progressPrinter(log: (msg: string) => void) {
  let lastFile = "";
  let lastPct = -10;
  return ({ file, received, total }: { file: string; received: number; total: number | null }) => {
    if (file !== lastFile) {
      lastFile = file;
      lastPct = -10;
    }
    if (!total) return;
    const pct = Math.floor((received / total) * 100);
    if (pct >= lastPct + 10) {
      lastPct = pct;
      log(`  downloading ${file}: ${pct}%`);
    }
  };
}
