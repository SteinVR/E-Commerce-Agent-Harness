import { readFile } from "node:fs/promises";

export type AuditFinding = {
  severity: "P0" | "P1" | "P2" | "P3";
  code: string;
  message: string;
};

export type AuditValidationResult = {
  ok: boolean;
  findings: AuditFinding[];
};

const SIDE_EFFECT_TOOLS = new Set(["write", "delete", "mkdir", "move"]);

export async function validateAuditLog(path: string, _options?: unknown): Promise<AuditValidationResult> {
  const events = await readAuditEvents(path);
  const findings: AuditFinding[] = [];

  if (!auditEventsHaveSuccessfulAnswer(events)) {
    findings.push({
      severity: "P2",
      code: "missing_answer",
      message: "audit log has no accepted native answer result",
    });
  }

  return {
    ok: findings.length === 0,
    findings,
  };
}

export async function auditLogHasSuccessfulAnswer(path: string): Promise<boolean> {
  return auditEventsHaveSuccessfulAnswer(await readAuditEvents(path));
}

export async function auditLogHasSuccessfulSideEffect(path: string): Promise<boolean> {
  return auditEventsHaveSuccessfulSideEffect(await readAuditEvents(path));
}

export function auditEventsHaveSuccessfulAnswer(events: Array<Record<string, unknown>>): boolean {
  return events.some((event) => isSuccessfulAnswerToolResult(event) || isSuccessfulAnswerExecutionEnd(event));
}

export function auditEventsHaveSuccessfulSideEffect(events: Array<Record<string, unknown>>): boolean {
  return events.some((event) => isSuccessfulSideEffect(event));
}

async function readAuditEvents(path: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function isSuccessfulAnswerToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && event.tool === "answer" && event.is_error === false;
}

function isSuccessfulAnswerExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && event.toolName === "answer" && event.isError === false;
}

function isSuccessfulSideEffect(event: Record<string, unknown>): boolean {
  return isSuccessfulSideEffectToolResult(event) || isSuccessfulSideEffectExecutionEnd(event);
}

function isSuccessfulSideEffectToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && typeof event.tool === "string" && SIDE_EFFECT_TOOLS.has(event.tool) && event.is_error === false;
}

function isSuccessfulSideEffectExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && typeof event.toolName === "string" && SIDE_EFFECT_TOOLS.has(event.toolName) && event.isError === false;
}
