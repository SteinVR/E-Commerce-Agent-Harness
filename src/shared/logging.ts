export type LogLevel = "INFO" | "WARN" | "ERROR";

export function timestamp(): string {
  return new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
}

export function formatRuntimeLog(level: LogLevel, message: string): string {
  return `[${timestamp()}] [${level}] - ${message}`;
}

export function summarizeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
