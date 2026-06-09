import { readFile } from "node:fs/promises";

import { type HarnessMode } from "./harness_mode.js";

export type AuditFinding = {
  severity: "P0" | "P1" | "P2" | "P3";
  code: string;
  message: string;
};

export type AuditValidationResult = {
  ok: boolean;
  findings: AuditFinding[];
};

export type AuditValidationOptions = {
  harnessMode?: HarnessMode | undefined;
};

const SIDE_EFFECT_TOOLS = new Set(["write", "delete", "mkdir", "move"]);
const ANSWER_OUTCOMES = new Set([
  "OUTCOME_OK",
  "OUTCOME_DENIED_SECURITY",
  "OUTCOME_NONE_CLARIFICATION",
  "OUTCOME_NONE_UNSUPPORTED",
  "OUTCOME_ERR_INTERNAL",
]);

export async function validateAuditLog(path: string, options: AuditValidationOptions = {}): Promise<AuditValidationResult> {
  const events = await readAuditEvents(path);
  const findings: AuditFinding[] = [];

  if (!auditEventsHaveSuccessfulAnswer(events)) {
    findings.push({
      severity: "P2",
      code: "missing_answer",
      message: "audit log has no accepted native answer result",
    });
  }
  validateMutationOutcomeOrder(events, findings);
  validateSuccessfulAnswerOutcome(events, findings);
  if (options.harnessMode === "strict") {
    validateSuccessfulAnswerSkillLoads(events, findings, ["outcome-decision-checklist", "self-review-gate"]);
    validateStrictChecklist(events, findings);
  }
  if (options.harnessMode === "codeact-preview") {
    validateSuccessfulAnswerSkillLoads(events, findings, ["codeact-task-solver"]);
    validateCodeActCommit(events, findings);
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

function validateMutationOutcomeOrder(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulSideEffect(event)) {
      continue;
    }
    const tool = sideEffectToolName(event);
    const gate = tool ? mutationGateForSideEffectAttempt(events, index, tool) : undefined;
    if (!gate) {
      findings.push({
        severity: "P2",
        code: "missing_mutation_gate",
        message: `successful ${tool ?? "mutation"} has no preceding mutation gate event`,
      });
    } else if (gate.allowed !== true || gate.state !== "OUTCOME_OK") {
      findings.push({
        severity: "P1",
        code: "mutation_without_allowed_gate",
        message: `successful ${tool ?? "mutation"} followed mutation gate allowed=${String(gate.allowed)} state=${String(gate.state)}`,
      });
    }

    const decision = latestAcceptedOutcomeDecision(events.slice(0, index));
    if (!decision) {
      findings.push({
        severity: "P2",
        code: "mutation_before_outcome",
        message: `successful ${tool ?? "mutation"} occurred before outcome decision`,
      });
      continue;
    }
    if (decision.outcome !== "OUTCOME_OK") {
      findings.push({
        severity: "P1",
        code: "mutation_after_non_ok_outcome",
        message: `successful ${tool ?? "mutation"} occurred after ${decision.outcome}`,
      });
    }
  }
}

function validateSuccessfulAnswerOutcome(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulAnswerToolResult(event)) {
      continue;
    }
    const outcome = answerOutcomeForResult(events, index, event);
    if (!outcome) {
      findings.push({ severity: "P2", code: "missing_answer_outcome", message: "successful answer result has no outcome proof" });
      continue;
    }

    const decision = latestAcceptedOutcomeDecision(events.slice(0, index + 1));
    if (!decision) {
      findings.push({ severity: "P2", code: "missing_outcome_decision", message: "successful answer has no outcome decision event" });
    } else if (decision.outcome !== outcome) {
      findings.push({
        severity: "P2",
        code: "answer_outcome_mismatch",
        message: `answer outcome ${outcome} does not match outcome decision ${decision.outcome}`,
      });
    }

    const finalValidation = latestFinalAnswerValidation(events.slice(0, index + 1));
    if (!finalValidation) {
      findings.push({ severity: "P2", code: "missing_final_validation", message: "successful answer has no final validation event" });
    } else if (finalValidation.allowed !== true) {
      findings.push({ severity: "P1", code: "blocked_final_validation", message: "successful answer followed a blocked final validation" });
    }
  }
}

function validateStrictChecklist(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulAnswerToolResult(event)) {
      continue;
    }
    const validation = latestFinalChecklistValidation(events.slice(0, index + 1));
    if (!validation) {
      findings.push({
        severity: "P2",
        code: "missing_final_checklist_validation",
        message: "strict-mode successful answer has no final checklist validation",
      });
    } else if (validation.allowed !== true) {
      findings.push({
        severity: "P1",
        code: "blocked_final_checklist_validation",
        message: "strict-mode successful answer followed a blocked checklist validation",
      });
    }
  }
}

function validateSuccessfulAnswerSkillLoads(
  events: Array<Record<string, unknown>>,
  findings: AuditFinding[],
  requiredSkills: string[],
): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulAnswerToolResult(event)) {
      continue;
    }
    const loaded = new Set(
      events
        .slice(0, index + 1)
        .filter((candidate) => candidate.type === "skill_load" && typeof candidate.name === "string")
        .map((candidate) => candidate.name as string),
    );
    for (const skill of requiredSkills) {
      if (!loaded.has(skill)) {
        findings.push({
          severity: "P2",
          code: "missing_mode_skill_load",
          message: `successful answer is missing required mode skill load: ${skill}`,
        });
      }
    }
  }
}

function validateCodeActCommit(events: Array<Record<string, unknown>>, findings: AuditFinding[]): void {
  for (const [index, event] of events.entries()) {
    if (!isSuccessfulAnswerToolResult(event)) {
      continue;
    }
    const validation = latestCodeActCommitValidation(events.slice(0, index + 1));
    if (!validation) {
      findings.push({
        severity: "P2",
        code: "missing_codeact_commit_validation",
        message: "codeact-preview successful answer has no commit_solution validation",
      });
    } else if (validation.allowed !== true) {
      findings.push({
        severity: "P1",
        code: "blocked_codeact_commit_validation",
        message: "codeact-preview successful answer followed a blocked commit validation",
      });
    }
  }
}

function mutationGateForSideEffectAttempt(
  events: Array<Record<string, unknown>>,
  sideEffectIndex: number,
  tool: string,
): Record<string, unknown> | undefined {
  const toolCallIndex = latestToolCallIndex(events, sideEffectIndex, tool);
  if (toolCallIndex < 0) {
    return undefined;
  }
  return events.slice(toolCallIndex + 1, sideEffectIndex).find((event) => event.type === "mutation_gate" && event.tool === tool);
}

function latestToolCallIndex(events: Array<Record<string, unknown>>, beforeIndex: number, tool: string): number {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "tool_call" && event.tool === tool) {
      return index;
    }
  }
  return -1;
}

function latestAcceptedOutcomeDecision(events: Array<Record<string, unknown>>): { outcome: string; state: string } | undefined {
  for (const event of [...events].reverse()) {
    if (event.type !== "outcome_decision" || event.accepted === false || typeof event.outcome !== "string") {
      continue;
    }
    if (!ANSWER_OUTCOMES.has(event.outcome)) {
      continue;
    }
    return { outcome: event.outcome, state: typeof event.state === "string" ? event.state : "" };
  }
  return undefined;
}

function latestFinalAnswerValidation(events: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return [...events].reverse().find((event) => event.type === "final_answer_validation");
}

function latestFinalChecklistValidation(events: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return [...events].reverse().find((event) => event.type === "final_checklist_validation");
}

function latestCodeActCommitValidation(events: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return [...events].reverse().find((event) => event.type === "codeact_commit_validation");
}

function answerOutcomeForResult(events: Array<Record<string, unknown>>, index: number, event: Record<string, unknown>): string | undefined {
  const details = event.details && typeof event.details === "object" ? (event.details as Record<string, unknown>) : {};
  if (typeof details.outcome === "string" && ANSWER_OUTCOMES.has(details.outcome)) {
    return details.outcome;
  }

  for (let offset = index - 1; offset >= 0; offset -= 1) {
    const candidate = events[offset];
    if (!candidate || candidate.type !== "tool_call" || candidate.tool !== "answer") {
      continue;
    }
    const params = candidate.params && typeof candidate.params === "object" ? (candidate.params as Record<string, unknown>) : {};
    return typeof params.outcome === "string" && ANSWER_OUTCOMES.has(params.outcome) ? params.outcome : undefined;
  }
  return undefined;
}

function isSuccessfulSideEffectToolResult(event: Record<string, unknown>): boolean {
  return event.type === "tool_result" && typeof event.tool === "string" && SIDE_EFFECT_TOOLS.has(event.tool) && event.is_error === false;
}

function isSuccessfulSideEffectExecutionEnd(event: Record<string, unknown>): boolean {
  return event.type === "tool_execution_end" && typeof event.toolName === "string" && SIDE_EFFECT_TOOLS.has(event.toolName) && event.isError === false;
}

function sideEffectToolName(event: Record<string, unknown> | undefined): string | undefined {
  if (!event) {
    return undefined;
  }
  if (typeof event.tool === "string" && SIDE_EFFECT_TOOLS.has(event.tool)) {
    return event.tool;
  }
  if (typeof event.toolName === "string" && SIDE_EFFECT_TOOLS.has(event.toolName)) {
    return event.toolName;
  }
  return undefined;
}
