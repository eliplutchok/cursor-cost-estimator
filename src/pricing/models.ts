import { CacheProfile, ModelPricing, Provider } from "../types";

/**
 * Static pricing data. All numbers are USD per million tokens and are sourced
 * from Cursor's published rates (cursor.com/docs/models-and-pricing), which
 * mirror each provider's public API list prices.
 *
 * Cache read/write prices are NOT stored per model: for every provider here the
 * write/read prices are exact multiples of the base input price (Anthropic
 * write 1.25x / read 0.1x; OpenAI and Cursor Composer read 0.1x with no write
 * premium). Those multipliers live in {@link CACHE_PROFILES}.
 *
 * This file is intentionally data-only so it can be refreshed without touching
 * logic. Verify periodically; providers change prices.
 */
export const MODEL_PRICING: ModelPricing[] = [
  // Anthropic Claude
  { id: "claude-opus-4-8", label: "Claude Opus 4.8", provider: "anthropic", inputPerMTok: 5, outputPerMTok: 25, contextWindow: 200_000 },
  { id: "claude-opus-4-7", label: "Claude Opus 4.7", provider: "anthropic", inputPerMTok: 5, outputPerMTok: 25, contextWindow: 200_000 },
  { id: "claude-4.5-opus", label: "Claude Opus 4.5", provider: "anthropic", inputPerMTok: 5, outputPerMTok: 25, contextWindow: 200_000 },
  { id: "claude-4.6-sonnet", label: "Claude Sonnet 4.6", provider: "anthropic", inputPerMTok: 3, outputPerMTok: 15, contextWindow: 200_000 },
  { id: "claude-4.5-sonnet", label: "Claude Sonnet 4.5", provider: "anthropic", inputPerMTok: 3, outputPerMTok: 15, contextWindow: 200_000 },
  { id: "claude-4-sonnet", label: "Claude Sonnet 4", provider: "anthropic", inputPerMTok: 3, outputPerMTok: 15, contextWindow: 200_000 },
  { id: "claude-4.5-haiku", label: "Claude Haiku 4.5", provider: "anthropic", inputPerMTok: 1, outputPerMTok: 5, contextWindow: 200_000 },

  // OpenAI GPT
  { id: "gpt-5.5", label: "GPT-5.5", provider: "openai", inputPerMTok: 1.25, outputPerMTok: 10, contextWindow: 272_000 },
  { id: "gpt-5.1-codex", label: "GPT-5.1 Codex", provider: "openai", inputPerMTok: 1.25, outputPerMTok: 10, contextWindow: 272_000 },
  { id: "gpt-5-codex", label: "GPT-5 Codex", provider: "openai", inputPerMTok: 1.25, outputPerMTok: 10, contextWindow: 272_000 },
  { id: "gpt-5", label: "GPT-5", provider: "openai", inputPerMTok: 1.25, outputPerMTok: 10, contextWindow: 272_000 },
  { id: "gpt-5-mini", label: "GPT-5 Mini", provider: "openai", inputPerMTok: 0.25, outputPerMTok: 2, contextWindow: 272_000 },

  // Cursor first-party (Composer)
  { id: "composer-2.5", label: "Composer 2.5", provider: "cursor", inputPerMTok: 0.5, outputPerMTok: 2.5, contextWindow: 200_000 },
  { id: "composer-2", label: "Composer 2", provider: "cursor", inputPerMTok: 0.5, outputPerMTok: 2.5, contextWindow: 200_000 },
  { id: "composer-1.5", label: "Composer 1.5", provider: "cursor", inputPerMTok: 3.5, outputPerMTok: 17.5, contextWindow: 200_000 },
  { id: "composer-1", label: "Composer 1", provider: "cursor", inputPerMTok: 1.25, outputPerMTok: 10, contextWindow: 200_000 },

  // Google Gemini
  { id: "gemini-3.1-pro", label: "Gemini 3.1 Pro", provider: "google", inputPerMTok: 2, outputPerMTok: 12, contextWindow: 1_000_000 },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", provider: "google", inputPerMTok: 0.3, outputPerMTok: 2.5, contextWindow: 1_000_000 },
];

/** Cache behavior per provider. See Anthropic prompt-caching docs. */
export const CACHE_PROFILES: Record<Provider, CacheProfile> = {
  anthropic: { supportsCache: true, ttlSeconds: 300, writeMultiplier: 1.25, readMultiplier: 0.1 },
  // OpenAI caches automatically with no write premium; reads are ~0.1x.
  openai: { supportsCache: true, ttlSeconds: 600, writeMultiplier: 1.0, readMultiplier: 0.1 },
  // Cursor Composer follows the Anthropic-style read discount, no write premium.
  cursor: { supportsCache: true, ttlSeconds: 300, writeMultiplier: 1.0, readMultiplier: 0.1 },
  // Gemini caching is less certain; price conservatively as uncached for now.
  google: { supportsCache: false, ttlSeconds: 0, writeMultiplier: 1.0, readMultiplier: 1.0 },
  unknown: { supportsCache: false, ttlSeconds: 0, writeMultiplier: 1.0, readMultiplier: 1.0 },
};

/** The Teams-plan surcharge applied on top of API pricing, per million tokens. */
export const TEAMS_TOKEN_RATE_PER_MTOK = 0.25;

const PRICING_BY_ID = new Map(MODEL_PRICING.map((m) => [m.id, m]));

// Models tried longest-id-first so that a decorated name like
// "gpt-5-mini-high" matches "gpt-5-mini" before the shorter "gpt-5".
const PRICING_BY_SPECIFICITY = [...MODEL_PRICING].sort((a, b) => b.id.length - a.id.length);

/**
 * Resolve pricing for a model name from Cursor's state. Tries an exact id match
 * first, then the most specific id that is a substring of the (decorated) name
 * (e.g. "claude-opus-4-8-thinking" -> "claude-opus-4-8").
 */
export function findPricing(modelName: string | undefined): ModelPricing | undefined {
  if (!modelName) {
    return undefined;
  }
  const exact = PRICING_BY_ID.get(modelName);
  if (exact) {
    return exact;
  }
  const normalized = modelName.toLowerCase();
  return PRICING_BY_SPECIFICITY.find((m) => normalized.includes(m.id));
}

export function cacheProfileFor(pricing: ModelPricing): CacheProfile {
  return CACHE_PROFILES[pricing.provider] ?? CACHE_PROFILES.unknown;
}
