import { CursorDb } from "./driver";
import { logger } from "../logger";

/** Bubble roles as stored by Cursor in `conversation[].type`. */
export const BubbleType = {
  User: 1,
  Assistant: 2,
} as const;

/** Max bound parameters per query; SQLite's historical limit is 999. */
const SQLITE_MAX_VARIABLES = 900;

/** An ordered reference to a message bubble within a conversation. */
export interface BubbleRef {
  bubbleId: string;
  /** See {@link BubbleType}; 0 when Cursor omitted it. */
  type: number;
}

/** A category node from Cursor's own prompt-context accounting. */
export interface RawContextCategory {
  categoryId: string;
  label: string;
  estimatedTokens: number;
}

/** The subset of `composerData:<id>` we care about, already parsed. */
export interface RawComposer {
  conversationId: string;
  modelName: string | undefined;
  maxMode: boolean;
  /** Context-size parameter such as "200k" / "300k" / "1m", if set. */
  contextParam: string | undefined;
  contextUsagePercent: number | undefined;
  categories: RawContextCategory[];
  /** Bubble ids currently being generated; non-empty means a turn is running. */
  generatingBubbleIds: string[];
  conversation: BubbleRef[];
  /** Cursor's own reported cost for the whole conversation (USD), if recorded. */
  cursorReportedUsd: number | undefined;
}

/** Text extracted from the assistant's contribution to a turn. */
export interface AssistantOutput {
  /** Concatenated assistant text + thinking, for output tokenization. */
  text: string;
  /** Number of tool-call bubbles; a proxy for extra model round-trips. */
  toolCallCount: number;
}

/** Shape of the parts of `composerData` we read (all fields optional/untrusted). */
interface ComposerJson {
  modelConfig?: {
    modelName?: string;
    maxMode?: boolean;
    selectedModels?: Array<{ modelId?: string; parameters?: Array<{ id?: string; value?: string }> }>;
  };
  promptContextUsageTree?: { nodes?: Array<{ kind?: string; categoryId?: string; label?: string; estimatedTokens?: number }> };
  contextUsagePercent?: number;
  generatingBubbleIds?: string[];
  conversation?: Array<{ bubbleId?: string; type?: number }>;
  fullConversationHeadersOnly?: Array<{ bubbleId?: string; type?: number }>;
  usageData?: Record<string, { costInCents?: number }>;
}

interface BubbleJson {
  type?: number;
  text?: string;
  allThinkingBlocks?: unknown;
  capabilityType?: unknown;
}

/**
 * Domain queries over Cursor's global state DB, which holds all conversation
 * data and message bubbles. All reads are cheap point/prefix lookups.
 */
export class CursorStore {
  constructor(private readonly global: CursorDb) {}

  /**
   * The conversation to show costs for: the most recently updated one. Cursor
   * only writes this (and the focused-tab state) to disk when you send, so the
   * numbers follow the chat you last interacted with, not tab switches.
   */
  async getActiveConversationId(): Promise<string | undefined> {
    try {
      const row = await this.global.get<{ key: string }>(
        `SELECT key FROM cursorDiskKV
         WHERE key LIKE 'composerData:%'
           AND json_extract(CAST(value AS TEXT), '$.lastUpdatedAt') IS NOT NULL
         ORDER BY json_extract(CAST(value AS TEXT), '$.lastUpdatedAt') DESC
         LIMIT 1`,
      );
      return row ? row.key.slice("composerData:".length) : undefined;
    } catch (err) {
      // The bundled SQLite may lack the JSON functions; fall back to scanning.
      logger.warn(`json_extract query failed, scanning instead: ${err instanceof Error ? err.message : String(err)}`);
      return this.getActiveConversationIdByScan();
    }
  }

  private async getActiveConversationIdByScan(): Promise<string | undefined> {
    const rows = await this.global.all<{ key: string; value: string | Buffer }>(
      `SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'`,
    );
    let bestKey: string | undefined;
    let bestTs = -1;
    for (const row of rows) {
      const ts = parseJson<{ lastUpdatedAt?: number }>(row.value)?.lastUpdatedAt ?? -1;
      if (ts > bestTs) {
        bestTs = ts;
        bestKey = row.key;
      }
    }
    return bestKey?.slice("composerData:".length);
  }

  async getComposer(conversationId: string): Promise<RawComposer | undefined> {
    const row = await this.global.get<{ value: string | Buffer }>(`SELECT value FROM cursorDiskKV WHERE key = ?`, [
      `composerData:${conversationId}`,
    ]);
    const data = row ? parseJson<ComposerJson>(row.value) : undefined;
    return data ? normalizeComposer(conversationId, data) : undefined;
  }

  /** Fetch and summarize the assistant bubbles produced in a turn. */
  async getAssistantOutput(conversationId: string, bubbleIds: string[]): Promise<AssistantOutput> {
    const parts: string[] = [];
    let toolCallCount = 0;

    for (const chunk of chunked(bubbleIds, SQLITE_MAX_VARIABLES)) {
      const keys = chunk.map((id) => `bubbleId:${conversationId}:${id}`);
      const placeholders = keys.map(() => "?").join(",");
      const rows = await this.global.all<{ value: string | Buffer }>(
        `SELECT value FROM cursorDiskKV WHERE key IN (${placeholders})`,
        keys,
      );
      for (const row of rows) {
        const bubble = parseJson<BubbleJson>(row.value);
        if (!bubble || bubble.type !== BubbleType.Assistant) {
          continue;
        }
        if (typeof bubble.text === "string" && bubble.text.length > 0) {
          parts.push(bubble.text);
        }
        const thinking = collectThinkingText(bubble.allThinkingBlocks);
        if (thinking) {
          parts.push(thinking);
        }
        if (bubble.capabilityType !== undefined && bubble.capabilityType !== null) {
          toolCallCount += 1;
        }
      }
    }

    return { text: parts.join("\n"), toolCallCount };
  }
}

function normalizeComposer(conversationId: string, data: ComposerJson): RawComposer {
  const modelConfig = data.modelConfig ?? {};
  const selected = modelConfig.selectedModels?.[0];
  const contextParam = selected?.parameters?.find((p) => p.id === "context")?.value;

  const categories: RawContextCategory[] = (data.promptContextUsageTree?.nodes ?? [])
    .filter((n) => n?.kind === "category" && typeof n.estimatedTokens === "number")
    .map((n) => ({ categoryId: n.categoryId ?? "unknown", label: n.label ?? n.categoryId ?? "unknown", estimatedTokens: n.estimatedTokens ?? 0 }));

  const conversationRaw = data.conversation ?? data.fullConversationHeadersOnly ?? [];
  const conversation: BubbleRef[] = conversationRaw
    .filter((b): b is { bubbleId: string; type?: number } => typeof b?.bubbleId === "string")
    .map((b) => ({ bubbleId: b.bubbleId, type: b.type ?? 0 }));

  return {
    conversationId,
    modelName: modelConfig.modelName ?? selected?.modelId,
    maxMode: Boolean(modelConfig.maxMode),
    contextParam,
    contextUsagePercent: typeof data.contextUsagePercent === "number" ? data.contextUsagePercent : undefined,
    categories,
    generatingBubbleIds: Array.isArray(data.generatingBubbleIds) ? data.generatingBubbleIds : [],
    conversation,
    cursorReportedUsd: sumUsageUsd(data.usageData),
  };
}

/** Sum Cursor's per-model `costInCents` into USD, or undefined if none recorded. */
function sumUsageUsd(usageData: ComposerJson["usageData"]): number | undefined {
  if (!usageData) {
    return undefined;
  }
  let cents = 0;
  let seen = false;
  for (const entry of Object.values(usageData)) {
    if (entry && typeof entry.costInCents === "number") {
      cents += entry.costInCents;
      seen = true;
    }
  }
  return seen ? cents / 100 : undefined;
}

/** Thinking blocks are stored either as strings or `{ text }` objects. */
function collectThinkingText(blocks: unknown): string {
  if (!Array.isArray(blocks)) {
    return "";
  }
  return blocks
    .map((b) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
    .filter(Boolean)
    .join("\n");
}

function parseJson<T>(value: string | Buffer | undefined): T | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  try {
    const text = Buffer.isBuffer(value) ? value.toString("utf8") : value;
    return JSON.parse(text) as T;
  } catch (err) {
    logger.error("Failed to parse JSON value from state DB.", err);
    return undefined;
  }
}

function* chunked<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) {
    yield items.slice(i, i + size);
  }
}
