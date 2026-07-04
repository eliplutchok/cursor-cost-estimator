import * as vscode from "vscode";

/** Thin wrapper around an output channel so modules can log without each
 * creating their own channel. */
class Logger {
  private channel: vscode.OutputChannel | undefined;

  init(channel: vscode.OutputChannel): void {
    this.channel = channel;
  }

  info(message: string): void {
    this.write("INFO", message);
  }

  warn(message: string): void {
    this.write("WARN", message);
  }

  error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : err ? String(err) : "";
    this.write("ERROR", detail ? `${message} ${detail}` : message);
  }

  private write(level: string, message: string): void {
    this.channel?.appendLine(`[${new Date().toISOString()}] ${level} ${message}`);
  }
}

export const logger = new Logger();
