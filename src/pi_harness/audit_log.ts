import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { ensureDir, writeJson } from "../shared/fs.js";

export type AuditEvent = {
  type: string;
  timestamp?: string;
  [key: string]: unknown;
};

export class AuditLogger {
  readonly runId: string;
  readonly rootDir: string;
  readonly jsonlPath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(logsRoot: string, label: string) {
    const safeLabel = label.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
    this.runId = `${new Date().toISOString().replace(/[:.]/g, "-")}_${safeLabel}_${randomUUID().slice(0, 8)}`;
    this.rootDir = join(logsRoot, this.runId);
    this.jsonlPath = join(this.rootDir, "audit.jsonl");
  }

  async init(): Promise<void> {
    await ensureDir(this.rootDir);
    await this.event({ type: "audit_start", run_id: this.runId });
  }

  async event(event: AuditEvent): Promise<void> {
    const payload = redact({
      timestamp: new Date().toISOString(),
      ...event,
    });
    const line = `${JSON.stringify(payload)}\n`;
    const write = this.writeQueue.catch(() => undefined).then(async () => {
      await ensureDir(this.rootDir);
      await appendFile(this.jsonlPath, line);
    });
    this.writeQueue = write;
    await write;
  }

  async saveArtifact(name: string, value: unknown): Promise<string> {
    const path = join(this.rootDir, name);
    await writeJson(path, redact(value));
    await this.event({ type: "artifact_saved", path });
    return path;
  }
}

export function redact(value: unknown): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = /(auth|token|secret|api[_-]?key|authorization|encrypted[_-]?content|thinking[_-]?signature)/i.test(key)
        ? "<redacted>"
        : redact(item);
    }
    return result;
  }
  return value;
}

function redactString(value: string): string {
  return value
    .replace(/\b(authorization)=Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1=Bearer <redacted>")
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token)=([^\s,"']+)/gi, "$1=<redacted>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer <redacted>")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, "<redacted>")
    .replace(/\b(authorization)=(?!Bearer\b)([^\s,"']+)/gi, "$1=<redacted>");
}
