import { ContextSnapshot, ModelPricing } from "../types";
import { RawComposer } from "../db/cursorStore";

/** Build a normalized context snapshot from Cursor's raw composer data. */
export function buildSnapshot(raw: RawComposer, pricing: ModelPricing | undefined): ContextSnapshot {
  const categories = raw.categories.map((c) => ({ id: c.categoryId, label: c.label, tokens: c.estimatedTokens }));
  const totalContextTokens = categories.reduce((sum, c) => sum + c.tokens, 0);

  const contextWindow =
    parseContextParam(raw.contextParam) ??
    pricing?.contextWindow ??
    deriveWindow(totalContextTokens, raw.contextUsagePercent) ??
    200_000;

  return {
    conversationId: raw.conversationId,
    modelName: raw.modelName ?? "unknown",
    maxMode: raw.maxMode,
    contextWindow,
    contextUsagePercent: raw.contextUsagePercent,
    categories,
    totalContextTokens,
  };
}

/** Convert a context parameter like "300k" or "1m" into a token count. */
function parseContextParam(param: string | undefined): number | undefined {
  if (!param) {
    return undefined;
  }
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(param.trim());
  if (!match) {
    return undefined;
  }
  const value = parseFloat(match[1]);
  const unit = match[2]?.toLowerCase();
  if (unit === "m") {
    return Math.round(value * 1_000_000);
  }
  if (unit === "k") {
    return Math.round(value * 1_000);
  }
  return Math.round(value);
}

/** Back out the window from Cursor's own fill percentage when nothing else is known. */
function deriveWindow(totalTokens: number, usagePercent: number | undefined): number | undefined {
  if (!usagePercent || usagePercent <= 0 || totalTokens <= 0) {
    return undefined;
  }
  return Math.round(totalTokens / (usagePercent / 100));
}
