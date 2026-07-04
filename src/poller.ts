import { BubbleRef, BubbleType, CursorStore, RawComposer } from "./db/cursorStore";
import { StateStore } from "./state/store";
import { StatusBar, StatusView } from "./ui/statusBar";
import { buildSnapshot } from "./engine/context";
import { estimateTurnCost, isCacheWarm, preSendLowerBound } from "./engine/cost";
import { countTokens } from "./engine/tokenizer";
import { cacheProfileFor, findPricing } from "./pricing/models";
import { CacheProfile, ContextSnapshot, ModelPricing } from "./types";
import { Settings } from "./settings";
import { logger } from "./logger";

/**
 * A turn is only priced once the conversation has stopped changing and is not
 * generating for this long. Agent turns pause between tool rounds (and Cursor
 * briefly clears its "generating" flag), so without this debounce we would
 * mistake an inter-round gap for the end of the turn.
 */
const TURN_SETTLE_MS = 2500;

/** Volatile, per-conversation bookkeeping that need not survive a restart. */
interface Runtime {
  /** Context tokens observed the last time the conversation was settled; used as
   * the starting context size when the next turn is priced. */
  lastIdleContextTokens: number;
  /** Last seen bubble count and when it last changed, for the settle debounce. */
  lastLength: number;
  stableSinceMs: number;
}

/** Everything derived once per tick and passed to the pricing step. */
interface TickContext {
  raw: RawComposer;
  snapshot: ContextSnapshot;
  pricing: ModelPricing;
  cache: CacheProfile;
  teamsRate: number;
  runtime: Runtime;
  now: number;
}

/**
 * Drives the whole extension: on a timer it reads Cursor's active conversation,
 * prices the pending send (lower bound), detects settled turns and prices them,
 * and pushes a view to the status bar.
 */
export class Poller {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private lastActiveId: string | undefined;
  private readonly runtime = new Map<string, Runtime>();

  constructor(
    private readonly store: CursorStore,
    private readonly state: StateStore,
    private readonly statusBar: StatusBar,
    private readonly settings: () => Settings,
  ) {}

  start(intervalMs: number): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Zero the running total for the conversation currently in view. Returns
   * false (without changing anything) if there is nothing to reset. */
  async resetActiveConversationTotal(): Promise<boolean> {
    const conversationId = await this.store.getActiveConversationId();
    if (!conversationId) {
      return false;
    }
    const raw = await this.store.getComposer(conversationId);
    if (!raw) {
      return false; // Avoid re-pricing history if we can't read the conversation.
    }
    this.state.reset(conversationId);
    this.state.update(conversationId, { costedBubbleCount: raw.conversation.length });
    await this.tick();
    return true;
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      return; // Skip if a previous (slow) read is still running.
    }
    this.ticking = true;
    try {
      const conversationId = await this.store.getActiveConversationId();
      if (!conversationId) {
        this.statusBar.render({ kind: "unavailable", reason: "no active conversation" });
        return;
      }
      const raw = await this.store.getComposer(conversationId);
      if (!raw) {
        this.statusBar.render({ kind: "unavailable", reason: "conversation not found" });
        return;
      }

      if (conversationId !== this.lastActiveId) {
        const cursorCost = raw.cursorReportedUsd !== undefined ? `$${raw.cursorReportedUsd.toFixed(2)}` : "n/a";
        logger.info(
          `Active conversation -> ${conversationId.slice(0, 8)} (${raw.conversation.length} bubbles, model ${raw.modelName}, Cursor-reported ${cursorCost}).`,
        );
        this.lastActiveId = conversationId;
      }

      this.reconcileBaseline(raw);
      const pricing = findPricing(raw.modelName);
      const snapshot = buildSnapshot(raw, pricing);
      if (!pricing) {
        this.statusBar.render({ kind: "noPricing", snapshot });
        return;
      }

      const ctx: TickContext = {
        raw,
        snapshot,
        pricing,
        cache: cacheProfileFor(pricing),
        teamsRate: this.settings().teamsRatePerMTok,
        runtime: this.runtimeFor(conversationId),
        now: Date.now(),
      };
      const turnInFlight = this.updateActivity(ctx);

      // Pricing waits for the turn to settle (so the running total never moves
      // mid-turn), but the readout itself always reflects the chat in view.
      if (!turnInFlight) {
        if (this.hasUnpricedCompletedTurn(raw)) {
          await this.priceCompletedTurns(ctx);
        }
        ctx.runtime.lastIdleContextTokens = snapshot.totalContextTokens;
      }
      this.statusBar.render(this.buildView(ctx));
    } catch (err) {
      logger.error("Poll tick failed.", err);
    } finally {
      this.ticking = false;
    }
  }

  /** Track conversation growth and decide whether a turn is still in flight. */
  private updateActivity(ctx: TickContext): boolean {
    const { raw, runtime, now } = ctx;
    const length = raw.conversation.length;
    if (length !== runtime.lastLength) {
      runtime.lastLength = length;
      runtime.stableSinceMs = now;
    }
    const generating = raw.generatingBubbleIds.length > 0;
    const hasUnpriced = length > this.state.get(raw.conversationId).costedBubbleCount;
    // Treat recent growth as "still busy" until it settles, so brief gaps
    // between tool rounds don't look like the end of the turn.
    return generating || (hasUnpriced && now - runtime.stableSinceMs < TURN_SETTLE_MS);
  }

  /** Adopt our starting point on first sight, and re-baseline if a conversation
   * was compacted (its bubble count shrank below what we had already priced). */
  private reconcileBaseline(raw: RawComposer): void {
    if (!this.state.has(raw.conversationId)) {
      this.state.update(raw.conversationId, { costedBubbleCount: raw.conversation.length });
      return;
    }
    const costed = this.state.get(raw.conversationId).costedBubbleCount;
    if (raw.conversation.length < costed) {
      this.state.update(raw.conversationId, { costedBubbleCount: raw.conversation.length });
    }
  }

  /** A turn is ready to price when new bubbles exist and end on an assistant reply. */
  private hasUnpricedCompletedTurn(raw: RawComposer): boolean {
    const costed = this.state.get(raw.conversationId).costedBubbleCount;
    if (raw.conversation.length <= costed) {
      return false;
    }
    return raw.conversation[raw.conversation.length - 1]?.type === BubbleType.Assistant;
  }

  /**
   * Price every turn that completed since we last looked. Usually there is
   * exactly one, but several can appear at once if they finished between polls,
   * so we split the new bubbles at user-message boundaries and price each turn.
   */
  private async priceCompletedTurns(ctx: TickContext): Promise<void> {
    const { raw, snapshot } = ctx;
    const st = this.state.get(raw.conversationId);
    const turns = splitIntoTurns(raw.conversation.slice(st.costedBubbleCount));

    let conversationTotalUsd = st.conversationTotalUsd;
    let previousContextTokens = st.previousContextTokens;
    let lastActivityMs = st.lastActivityMs;
    let lastTurnUsd = st.lastTurnUsd;

    for (let i = 0; i < turns.length; i++) {
      const isMostRecent = i === turns.length - 1;
      const assistantIds = turns[i].filter((r) => r.type === BubbleType.Assistant).map((r) => r.bubbleId);
      const output = await this.store.getAssistantOutput(raw.conversationId, assistantIds);
      const outputTokens = countTokens(output.text);
      const rounds = output.toolCallCount + 1;

      // We only have the current context tree, so only the most recent turn can
      // use real start/end sizes; earlier collapsed turns are approximated by
      // the running previous context (each still charged once, with its rounds).
      const startContextTokens =
        isMostRecent && ctx.runtime.lastIdleContextTokens > 0 ? ctx.runtime.lastIdleContextTokens : previousContextTokens;
      const endContextTokens = isMostRecent ? snapshot.totalContextTokens : Math.max(startContextTokens, previousContextTokens);

      const turn = estimateTurnCost({
        startContextTokens,
        endContextTokens,
        outputTokens,
        rounds,
        pricing: ctx.pricing,
        cache: ctx.cache,
        warmAtStart: isCacheWarm(ctx.cache, lastActivityMs, ctx.now),
        previousContextTokens,
        teamsRatePerMTok: ctx.teamsRate,
      });

      conversationTotalUsd += turn.totalUsd;
      previousContextTokens = endContextTokens;
      lastActivityMs = ctx.now;
      lastTurnUsd = turn.totalUsd;
      logger.info(
        `Turn priced for ${raw.conversationId.slice(0, 8)}: ${turn.totalUsd.toFixed(4)} USD ` +
          `(rounds=${rounds}, output=${outputTokens}, ctx ${startContextTokens}->${endContextTokens}).`,
      );
    }

    this.state.update(raw.conversationId, {
      conversationTotalUsd,
      lastTurnUsd,
      lastActivityMs,
      previousContextTokens,
      costedBubbleCount: raw.conversation.length,
    });
  }

  private buildView(ctx: TickContext): StatusView {
    const st = this.state.get(ctx.raw.conversationId);
    const warm = isCacheWarm(ctx.cache, st.lastActivityMs, ctx.now);
    const preSend = preSendLowerBound(
      ctx.snapshot,
      ctx.pricing,
      ctx.cache,
      { warmAtStart: warm, previousContextTokens: st.previousContextTokens },
      ctx.teamsRate,
    );
    return {
      kind: "estimate",
      snapshot: ctx.snapshot,
      pricing: ctx.pricing,
      cacheReadPerMTok: round(ctx.pricing.inputPerMTok * ctx.cache.readMultiplier),
      preSend,
      lastTurnUsd: st.lastTurnUsd,
      conversationTotalUsd: st.conversationTotalUsd,
      cursorReportedUsd: ctx.raw.cursorReportedUsd,
    };
  }

  private runtimeFor(conversationId: string): Runtime {
    let runtime = this.runtime.get(conversationId);
    if (!runtime) {
      runtime = { lastIdleContextTokens: 0, lastLength: -1, stableSinceMs: 0 };
      this.runtime.set(conversationId, runtime);
    }
    return runtime;
  }
}

/** Round to 4 decimals for display of derived rates. */
function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Group bubbles into turns, starting a new turn at each user message. */
function splitIntoTurns(refs: BubbleRef[]): BubbleRef[][] {
  const turns: BubbleRef[][] = [];
  for (const ref of refs) {
    if (ref.type === BubbleType.User || turns.length === 0) {
      turns.push([]);
    }
    turns[turns.length - 1].push(ref);
  }
  return turns;
}
