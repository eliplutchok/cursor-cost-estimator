import * as vscode from "vscode";
import { ContextSnapshot, ModelPricing, PreSendEstimate } from "../types";

/** A view model describing exactly what the status bar should show. */
export type StatusView =
  | { kind: "unavailable"; reason: string }
  | { kind: "noPricing"; snapshot: ContextSnapshot }
  | {
      kind: "estimate";
      snapshot: ContextSnapshot;
      pricing: ModelPricing;
      cacheReadPerMTok: number;
      preSend: PreSendEstimate;
      lastTurnUsd: number;
      conversationTotalUsd: number;
      /** Cursor's own reported cost for this conversation (all-time), if known. */
      cursorReportedUsd: number | undefined;
    };

const COMMAND_ID = "cursorCostEstimator.showDetails";
const ICON_COST = "$(flame)";
const TOKENS_PER_K = 1000;

export class StatusBar {
  private readonly item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = COMMAND_ID;
    this.item.name = "Cursor Cost Estimator";
  }

  render(view: StatusView): void {
    switch (view.kind) {
      case "unavailable":
        this.item.text = `${ICON_COST} cost n/a`;
        this.item.tooltip = new vscode.MarkdownString(`Cursor Cost Estimator unavailable: ${view.reason}`);
        break;

      case "noPricing":
        this.item.text = `${ICON_COST} ${view.snapshot.modelName}: no price`;
        this.item.tooltip = this.buildTooltip(view.snapshot, [
          `No published pricing for **${view.snapshot.modelName}**.`,
          `Context: ${formatTokens(view.snapshot.totalContextTokens)} tokens.`,
        ]);
        break;

      case "estimate": {
        this.item.text = this.estimateText(view);
        this.item.tooltip = this.estimateTooltip(view);
        break;
      }
    }
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }

  private estimateText(view: Extract<StatusView, { kind: "estimate" }>): string {
    const preSend = `≥ ${formatUsd(view.preSend.totalUsd)}`;
    if (view.conversationTotalUsd <= 0) {
      return `${ICON_COST} ${preSend}`;
    }
    return `${ICON_COST} ${preSend} · Σ ${formatUsd(view.conversationTotalUsd)}`;
  }

  private estimateTooltip(view: Extract<StatusView, { kind: "estimate" }>): vscode.MarkdownString {
    const { preSend, pricing } = view;
    const lines: string[] = [];

    // Send-now lower bound, with the cache split spelled out.
    lines.push(`**Send now (lower bound): ${formatUsd(preSend.totalUsd)}**`);
    lines.push("_Input/context only; output and tool calls add more._");
    if (preSend.warm) {
      lines.push(`- cached: ${formatTokens(preSend.cachedTokens)} tok × $${pricing.provider === "unknown" ? "?" : view.cacheReadPerMTok}/M (cache read)`);
      lines.push(`- fresh: ${formatTokens(preSend.freshTokens)} tok × $${pricing.inputPerMTok}/M (input)`);
      lines.push(`- cache: warm (recent activity, context reused cheaply)`);
    } else {
      lines.push(`- ${formatTokens(preSend.contextTokens)} tok × $${pricing.inputPerMTok}/M (input)`);
      lines.push(`- cache: cold (full context billed at input price)`);
    }
    if (preSend.surchargeUsd > 0) {
      lines.push(`- teams surcharge: ${formatUsd(preSend.surchargeUsd)}`);
    }

    lines.push("");
    if (view.lastTurnUsd > 0) {
      lines.push(`**Last turn:** ${formatUsd(view.lastTurnUsd)} (est.)`);
    }
    lines.push(`**Conversation total:** ${formatUsd(view.conversationTotalUsd)} _(our est., since installed)_`);
    if (view.cursorReportedUsd !== undefined) {
      lines.push(`**Cursor's own tally:** ${formatUsd(view.cursorReportedUsd)} _(all-time, this chat)_`);
    }
    lines.push("");
    lines.push(`**Rates** (per 1M tok): input $${pricing.inputPerMTok} · output $${pricing.outputPerMTok} · cache read $${view.cacheReadPerMTok}`);

    return this.buildTooltip(view.snapshot, lines);
  }

  /** Compose the shared header (model + context breakdown) with extra lines. */
  private buildTooltip(snapshot: ContextSnapshot, lines: string[]): vscode.MarkdownString {
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`### Cursor Cost Estimator\n\n`);
    md.appendMarkdown(lines.join("\n") + "\n\n");

    const modeSuffix = snapshot.maxMode ? " · max mode" : "";
    md.appendMarkdown(`**Model:** ${snapshot.modelName}${modeSuffix}\n\n`);

    const percent =
      snapshot.contextUsagePercent !== undefined ? ` (${snapshot.contextUsagePercent.toFixed(1)}% of window)` : "";
    md.appendMarkdown(`**Context:** ${formatTokens(snapshot.totalContextTokens)} tokens${percent}\n\n`);

    const rows = snapshot.categories
      .filter((c) => c.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .map((c) => `| ${c.label} | ${formatTokens(c.tokens)} |`)
      .join("\n");
    if (rows) {
      md.appendMarkdown(`| Context piece | Tokens |\n| --- | --- |\n${rows}\n\n`);
    }

    md.appendMarkdown(`_Estimate from local Cursor data; caching is modeled, not measured._`);
    return md;
  }
}

function formatUsd(usd: number): string {
  if (usd === 0) {
    return "$0";
  }
  if (usd < 1) {
    return `$${usd.toFixed(4)}`;
  }
  return `$${usd.toFixed(2)}`;
}

function formatTokens(tokens: number): string {
  if (tokens >= TOKENS_PER_K) {
    return `${(tokens / TOKENS_PER_K).toFixed(1)}k`;
  }
  return `${Math.round(tokens)}`;
}
