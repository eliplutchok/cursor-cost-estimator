import * as vscode from "vscode";
import { TEAMS_TOKEN_RATE_PER_MTOK } from "./pricing/models";

export const CONFIG_SECTION = "cursorCostEstimator";

const DEFAULT_POLL_INTERVAL_MS = 2000;

/** Resolved, ready-to-use configuration for the current tick. */
export interface Settings {
  pollIntervalMs: number;
  /** Per-million-token surcharge to add (0 when the Teams rate is disabled). */
  teamsRatePerMTok: number;
}

export function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return {
    pollIntervalMs: config.get<number>("pollIntervalMs", DEFAULT_POLL_INTERVAL_MS),
    teamsRatePerMTok: config.get<boolean>("includeTeamsTokenRate", false) ? TEAMS_TOKEN_RATE_PER_MTOK : 0,
  };
}
