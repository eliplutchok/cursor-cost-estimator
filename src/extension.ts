import * as path from "path";
import * as vscode from "vscode";
import { CursorDb } from "./db/driver";
import { CursorStore } from "./db/cursorStore";
import { StateStore } from "./state/store";
import { StatusBar } from "./ui/statusBar";
import { Poller } from "./poller";
import { CONFIG_SECTION, readSettings } from "./settings";
import { logger } from "./logger";

/** `state.vscdb` sits one directory above the extension's own storage folder. */
function siblingStateDb(storage: vscode.Uri | undefined): string | undefined {
  return storage ? path.join(path.dirname(storage.fsPath), "state.vscdb") : undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Cursor Cost Estimator");
  context.subscriptions.push(output);
  logger.init(output);
  logger.info("Activating Cursor Cost Estimator.");

  const statusBar = new StatusBar();
  context.subscriptions.push(statusBar);

  const globalDbPath = siblingStateDb(context.globalStorageUri);
  const globalDb = globalDbPath ? CursorDb.open(globalDbPath) : undefined;
  if (!globalDb) {
    statusBar.render({ kind: "unavailable", reason: "could not open Cursor's local state database" });
    registerCommands(context, output, undefined);
    return;
  }
  context.subscriptions.push({ dispose: () => globalDb.dispose() });

  const store = new CursorStore(globalDb);
  const state = new StateStore(context.globalState);
  const poller = new Poller(store, state, statusBar, readSettings);
  poller.start(readSettings().pollIntervalMs);
  context.subscriptions.push({ dispose: () => poller.stop() });

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(CONFIG_SECTION)) {
        return;
      }
      poller.start(readSettings().pollIntervalMs);
    }),
  );

  registerCommands(context, output, poller);
  logger.info("Cursor Cost Estimator active.");
}

export function deactivate(): void {
  logger.info("Deactivating Cursor Cost Estimator.");
}

function registerCommands(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
  poller: Poller | undefined,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorCostEstimator.showDetails", () => output.show(true)),
    vscode.commands.registerCommand("cursorCostEstimator.resetConversationTotal", async () => {
      const didReset = poller ? await poller.resetActiveConversationTotal() : false;
      void vscode.window.showInformationMessage(
        didReset ? "Cost Estimator: reset the active conversation total." : "Cost Estimator: no active conversation to reset.",
      );
    }),
  );
}
