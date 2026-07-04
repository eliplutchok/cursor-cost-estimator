import { CacheProfile, ContextSnapshot, CostBreakdown, ModelPricing, PreSendEstimate } from "../types";

const PER_MILLION = 1_000_000;

/** USD for `tokens` priced at `perMTok` dollars per million tokens. */
function usd(tokens: number, perMTok: number): number {
  return (Math.max(0, tokens) / PER_MILLION) * perMTok;
}

/**
 * Whether a provider's cache from a prior send is expected to still be alive.
 * The cache TTL is refreshed on every hit, so any activity within the window
 * keeps it warm.
 */
export function isCacheWarm(cache: CacheProfile, lastActivityMs: number, referenceMs: number): boolean {
  if (!cache.supportsCache || lastActivityMs <= 0) {
    return false;
  }
  return referenceMs - lastActivityMs < cache.ttlSeconds * 1000;
}

/** State needed to decide how much of the input is served from cache. */
export interface CacheContext {
  /** True if the prior turn's cache is expected to still be alive. */
  warmAtStart: boolean;
  /** Context size (tokens) of the previous send; the candidate cached prefix. */
  previousContextTokens: number;
}

/**
 * Lower bound on the cost of sending the current message right now.
 *
 * This deliberately prices only the input/context of a single model request and
 * ignores the model's output and any tool-call round-trips, so the real turn
 * cost is always at least this. When the cache is warm the shared prefix is
 * priced as a cache hit; otherwise the context is priced once at base input
 * (no cache-write premium is added, keeping this a true floor).
 */
export function preSendLowerBound(
  snapshot: ContextSnapshot,
  pricing: ModelPricing,
  cache: CacheProfile,
  ctx: CacheContext,
  teamsRatePerMTok: number,
): PreSendEstimate {
  const contextTokens = snapshot.totalContextTokens;
  const warm = cache.supportsCache && ctx.warmAtStart && ctx.previousContextTokens > 0;

  let cachedTokens = 0;
  let freshTokens = contextTokens;
  if (warm) {
    cachedTokens = Math.min(ctx.previousContextTokens, contextTokens);
    freshTokens = Math.max(0, contextTokens - cachedTokens);
  }

  const inputUsd = usd(cachedTokens, pricing.inputPerMTok * cache.readMultiplier) + usd(freshTokens, pricing.inputPerMTok);
  const surchargeUsd = usd(contextTokens, teamsRatePerMTok);
  return { contextTokens, cachedTokens, freshTokens, warm, inputUsd, surchargeUsd, totalUsd: inputUsd + surchargeUsd };
}

export interface TurnCostInput {
  /** Context tokens when the turn started (the first request's prompt size). */
  startContextTokens: number;
  /** Context tokens after the turn finished. */
  endContextTokens: number;
  /** Tokens the assistant generated across the whole turn. */
  outputTokens: number;
  /** Number of model requests in the turn (tool calls + 1). */
  rounds: number;
  pricing: ModelPricing;
  cache: CacheProfile;
  /** Cache state at the moment the turn began. */
  warmAtStart: boolean;
  previousContextTokens: number;
  teamsRatePerMTok: number;
}

/**
 * Estimate what a completed agent turn cost.
 *
 * An agent turn is one user message that can trigger several model requests, one
 * per tool call, each re-sending the growing context. We model it as:
 *   - Request 1 pays for the starting context: a cache hit on the still-warm
 *     prior prefix (or a cache-write to populate it when cold).
 *   - Requests 2..R happen seconds apart, so the shared prefix is always a cache
 *     hit; only content added during the turn is written. We size each of those
 *     re-reads by the mean of the start/end context, since the true per-request
 *     sizes are not stored locally.
 *   - Output is billed at the output rate.
 * This is an approximation meant to be tuned against Cursor's reported cost.
 */
export function estimateTurnCost(input: TurnCostInput): CostBreakdown {
  const { pricing, cache } = input;
  const start = Math.max(0, input.startContextTokens);
  const end = Math.max(start, input.endContextTokens);
  const grownTokens = end - start;
  const averageContext = (start + end) / 2;
  const rounds = Math.max(1, input.rounds);

  let inputUsd = 0;
  let billedInputTokens = 0;

  if (cache.supportsCache) {
    if (input.warmAtStart && input.previousContextTokens > 0) {
      const cached = Math.min(input.previousContextTokens, start);
      const fresh = Math.max(0, start - cached);
      inputUsd += usd(cached, pricing.inputPerMTok * cache.readMultiplier);
      inputUsd += usd(fresh, pricing.inputPerMTok * cache.writeMultiplier);
    } else {
      inputUsd += usd(start, pricing.inputPerMTok * cache.writeMultiplier);
    }
    billedInputTokens += start;

    if (rounds > 1) {
      const reReadTokens = (rounds - 1) * averageContext;
      inputUsd += usd(reReadTokens, pricing.inputPerMTok * cache.readMultiplier);
      inputUsd += usd(grownTokens, pricing.inputPerMTok * cache.writeMultiplier);
      billedInputTokens += reReadTokens + grownTokens;
    }
  } else {
    const total = rounds * averageContext;
    inputUsd += usd(total, pricing.inputPerMTok);
    billedInputTokens += total;
  }

  const outputUsd = usd(input.outputTokens, pricing.outputPerMTok);
  const surchargeUsd = usd(billedInputTokens + input.outputTokens, input.teamsRatePerMTok);

  return { inputUsd, outputUsd, surchargeUsd, totalUsd: inputUsd + outputUsd + surchargeUsd };
}
