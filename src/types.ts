/**
 * Shared domain types for the cost estimator.
 *
 * Token counts are whole tokens; money is always tracked in USD as a floating
 * point number of dollars unless a name says otherwise.
 */

export type Provider = "anthropic" | "openai" | "google" | "cursor" | "unknown";

/** Per-model base pricing. Cache read/write rates are derived from the
 * provider's {@link CacheProfile} multipliers, which are exact for Cursor's
 * published Anthropic/OpenAI/Composer tables. */
export interface ModelPricing {
  /** Matches `modelConfig.modelName` in Cursor's state (e.g. "claude-opus-4-8"). */
  id: string;
  label: string;
  provider: Provider;
  inputPerMTok: number;
  outputPerMTok: number;
  /** Default context window in tokens; may be overridden by the model params. */
  contextWindow: number;
}

/** How a provider's prompt caching behaves, used to price cached input. */
export interface CacheProfile {
  supportsCache: boolean;
  /** Seconds a cache entry survives without a hit (refreshed on each hit). */
  ttlSeconds: number;
  /** Multiplier on base input price for the first (write) send of a prefix. */
  writeMultiplier: number;
  /** Multiplier on base input price for a cache hit. */
  readMultiplier: number;
}

/** A single category of the prompt as reported by Cursor's own accounting. */
export interface ContextCategory {
  id: string;
  label: string;
  tokens: number;
}

/** Everything we know about the prompt that is about to be / was sent. */
export interface ContextSnapshot {
  conversationId: string;
  modelName: string;
  maxMode: boolean;
  contextWindow: number;
  contextUsagePercent: number | undefined;
  categories: ContextCategory[];
  /** Sum of all category tokens. */
  totalContextTokens: number;
}

/** Result of pricing a single message send / turn. Kept self-consistent:
 * `totalUsd === inputUsd + outputUsd + surchargeUsd`. */
export interface CostBreakdown {
  inputUsd: number;
  outputUsd: number;
  /** Teams-plan Cursor Token Rate applied on top of API pricing (0 if disabled). */
  surchargeUsd: number;
  totalUsd: number;
}

/** Detailed lower-bound estimate for sending the current message, for display. */
export interface PreSendEstimate {
  contextTokens: number;
  /** Portion of context expected to be served from cache (0 when cold). */
  cachedTokens: number;
  /** Portion billed at full input price. */
  freshTokens: number;
  warm: boolean;
  inputUsd: number;
  surchargeUsd: number;
  totalUsd: number;
}
