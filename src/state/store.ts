import * as vscode from "vscode";

/** Per-conversation totals that must survive Cursor restarts. */
export interface ConversationState {
  /** Running estimated cost for the whole conversation, in USD. */
  conversationTotalUsd: number;
  /** Estimated cost of the most recently completed turn, in USD. */
  lastTurnUsd: number;
  /** Wall-clock time (ms) of the last completed turn; drives cache warmth. */
  lastActivityMs: number;
  /** Context tokens sent on the previous turn; the candidate cached prefix. */
  previousContextTokens: number;
  /** Number of ordered conversation entries already priced. */
  costedBubbleCount: number;
}

const STORAGE_KEY = "cursorCostEstimator.conversations.v1";

function emptyState(): ConversationState {
  return {
    conversationTotalUsd: 0,
    lastTurnUsd: 0,
    lastActivityMs: 0,
    previousContextTokens: 0,
    costedBubbleCount: 0,
  };
}

/** Persists conversation totals in the extension's global Memento. */
export class StateStore {
  private readonly cache: Record<string, ConversationState>;

  constructor(private readonly memento: vscode.Memento) {
    this.cache = memento.get<Record<string, ConversationState>>(STORAGE_KEY, {});
  }

  has(conversationId: string): boolean {
    return conversationId in this.cache;
  }

  get(conversationId: string): ConversationState {
    return this.cache[conversationId] ?? emptyState();
  }

  update(conversationId: string, patch: Partial<ConversationState>): ConversationState {
    const next = { ...this.get(conversationId), ...patch };
    this.cache[conversationId] = next;
    void this.memento.update(STORAGE_KEY, this.cache);
    return next;
  }

  reset(conversationId: string): void {
    this.cache[conversationId] = emptyState();
    void this.memento.update(STORAGE_KEY, this.cache);
  }
}
